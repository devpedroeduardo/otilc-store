import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import type { OrderStatus, PaymentChargeDto, PaymentMethod, PixChargeDto } from '@otilc/shared';
import { ENV, pixConfig, type Env } from '../config/env';
import { DB, type Database } from '../db/client';
import { orders, payments } from '../db/schema';
import { PIX_PROVIDER, isOrderId, toChargeStatus, type PixProvider } from './mercadopago.client';
import {
  ChargeCreationGate,
  PIX_CREATE_CONCURRENCY,
  chargeCreateLockKey,
} from './charge-creation-gate';
import { isOrderlessMarker } from './card-attempt';
import { toCardDto } from './card-charge-dto';
import { PaymentTransitionService } from './payment-transition.service';
import { pixError } from './pix-errors';
import { PIX_EXPIRATION_TIME, pixExpiresAt } from './pix-expiration';

/** Intervalo mínimo entre duas consultas sob demanda ao Mercado Pago para o mesmo pedido. */
export const ON_DEMAND_CHECK_SECONDS = 20;

// O teto e a espera valem para Pix e cartão juntos (spec-045); continuam exportados daqui.
export { PIX_CREATE_CONCURRENCY, PIX_CREATE_WAIT_MS } from './charge-creation-gate';

type PaymentRow = typeof payments.$inferSelect;

/** Resultado da criação feita sob a trava do pedido. */
type CreateOutcome =
  | { kind: 'charge'; charge: PixChargeDto; created: boolean }
  | { kind: 'not_payable' | 'conflict'; providerPaymentId: string };

@Injectable()
export class PixService {
  private readonly logger = new Logger(PixService.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    @Inject(PIX_PROVIDER) private readonly provider: PixProvider | null,
    @Inject(PaymentTransitionService) private readonly transition: PaymentTransitionService,
    @Inject(ChargeCreationGate) private readonly gate: ChargeCreationGate,
  ) {}

  /**
   * Cria a cobrança Pix do pedido, ou devolve a PENDING que já existe (sem chamar o provedor).
   * O valor é sempre o total do pedido no banco. Chamadas simultâneas para o mesmo pedido entram
   * uma de cada vez (trava consultiva por pedido, spec-022): só a primeira chama o Mercado Pago, e
   * as outras devolvem a cobrança que ela gravou. O UNIQUE de `provider_payment_id` e o índice de
   * uma PENDING por pedido continuam barrando gravação duplicada.
   * A gravação revalida o pedido com ele travado; se ele deixou de ser pagável enquanto o Mercado
   * Pago criava o Pix, nada é gravado, o Pix é cancelado lá e a resposta é ORDER_NOT_PAYABLE.
   * Antes do banco, duas filas em memória poupam o pool de conexões: as chamadas do mesmo pedido
   * esperam a anterior terminar, e no máximo `PIX_CREATE_CONCURRENCY` criações por instância seguram
   * conexão ao mesmo tempo, somando as de cartão (`ChargeCreationGate`). A trava no banco continua
   * valendo entre instâncias, e é a mesma da criação no cartão (spec-045).
   * Com uma cobrança no cartão PENDING (em análise), a resposta é PAYMENT_IN_PROGRESS.
   */
  createCharge(orderId: string): Promise<{ charge: PixChargeDto; created: boolean }> {
    return this.gate.run(
      orderId,
      () => this.createChargeNow(orderId),
      () => {
        this.logger.warn(
          `Pix do pedido ${orderId} recusado: ${PIX_CREATE_CONCURRENCY} criações em andamento.`,
        );
        return pixError('PIX_UNAVAILABLE');
      },
    );
  }

  private async createChargeNow(
    orderId: string,
  ): Promise<{ charge: PixChargeDto; created: boolean }> {
    const config = pixConfig(this.env);
    const provider = this.provider;
    if (!config || !provider) throw pixError('PIX_UNAVAILABLE');

    const order = await this.db.query.orders.findFirst({
      where: eq(orders.id, orderId),
      columns: {
        id: true,
        number: true,
        status: true,
        totalCents: true,
        expiresAt: true,
        customerEmail: true,
        customerName: true,
      },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    if (order.status !== 'PENDING_PAYMENT' || order.expiresAt.getTime() <= Date.now()) {
      throw pixError('ORDER_NOT_PAYABLE');
    }

    // Uma criação por pedido de cada vez (spec-022): a trava consultiva da transação fica segurada
    // da leitura da cobrança pendente até a gravação, inclusive durante a chamada ao Mercado Pago.
    // Quem chega depois espera e lê a cobrança que a primeira gravou. Ela é liberada no commit ou
    // no rollback (erro e timeout inclusive), e a chave é o hash de 64 bits do id do pedido.
    const result = await this.db.transaction(async (tx): Promise<CreateOutcome> => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${chargeCreateLockKey(orderId)}, 0))`,
      );

      // Quem esperou a trava relê o pedido: ele pode ter sido pago, cancelado ou vencido enquanto a
      // chamada anterior criava o Pix, e a resposta não pode sair com o status de antes da espera.
      const current = await tx.query.orders.findFirst({
        where: eq(orders.id, orderId),
        columns: { status: true, expiresAt: true },
      });
      if (current?.status !== 'PENDING_PAYMENT' || current.expiresAt.getTime() <= Date.now()) {
        throw pixError('ORDER_NOT_PAYABLE');
      }

      const pending = await tx.query.payments.findFirst({
        where: and(eq(payments.orderId, orderId), eq(payments.status, 'PENDING')),
      });
      if (pending?.method === 'pix') {
        return { kind: 'charge', charge: toDto(pending, current), created: false };
      }
      // Cartão em análise: nenhuma cobrança nova até o Mercado Pago decidir (spec-045).
      if (pending) throw pixError('PAYMENT_IN_PROGRESS');

      // A tentativa conta só os Pix do pedido: as do cartão têm chave própria (spec-045).
      const [{ attempts }] = await tx
        .select({ attempts: count() })
        .from(payments)
        .where(and(eq(payments.orderId, orderId), eq(payments.method, 'pix')));
      const expiresAt = pixExpiresAt(new Date());

      let remote;
      try {
        remote = await provider.createPixPayment({
          orderId,
          orderNumber: order.number,
          amountCents: order.totalCents,
          payerEmail: order.customerEmail,
          payerFirstName: firstName(order.customerName),
          expirationTime: PIX_EXPIRATION_TIME,
          idempotencyKey: `otilc-pix-${orderId}-${attempts + 1}`,
        });
      } catch (err) {
        this.logger.warn(`Falha ao criar o Pix do pedido ${orderId}: ${(err as Error).message}`);
        throw pixError('PIX_UNAVAILABLE');
      }
      const status = toChargeStatus(remote.status, remote.statusDetail);
      if (!status) {
        this.logger.warn(
          `Pix do pedido ${orderId} criado com status "${remote.status}/${remote.statusDetail ?? ''}".`,
        );
        throw pixError('PIX_UNAVAILABLE');
      }

      // Grava com o pedido travado (pedido → cobrança, a ordem do `PaymentTransitionService`) e só
      // se ele ainda pode ser pago: o painel trava o mesmo pedido ao marcar pago ou cancelar
      // (spec-019), então ou a cobrança entra antes e o painel a vê, ou o painel grava antes e ela
      // não entra.
      const [locked] = await tx
        .select({ status: orders.status, expiresAt: orders.expiresAt })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for('update');
      if (locked?.status !== 'PENDING_PAYMENT' || locked.expiresAt.getTime() <= Date.now()) {
        return { kind: 'not_payable', providerPaymentId: remote.id };
      }
      const [row] = await tx
        .insert(payments)
        .values({
          orderId,
          providerPaymentId: remote.id,
          status,
          amountCents: order.totalCents,
          qrCode: remote.qrCode,
          qrCodeBase64: remote.qrCodeBase64,
          expiresAt,
        })
        .onConflictDoNothing()
        .returning();
      if (row) return { kind: 'charge', charge: toDto(row, locked), created: true };
      return { kind: 'conflict', providerPaymentId: remote.id };
    });

    if (result.kind === 'charge') return { charge: result.charge, created: result.created };
    if (result.kind === 'not_payable') {
      // O pedido saiu de PENDING_PAYMENT (ou venceu) durante a criação: o Pix recém-criado no
      // Mercado Pago é cancelado, já sem trava aberta. Falha só vai para o log (o Pix vence sozinho).
      await this.cancelOrphan(orderId, result.providerPaymentId);
      throw pixError('ORDER_NOT_PAYABLE');
    }

    // Conflito na gravação mesmo com a trava (ex.: o UNIQUE de provider_payment_id).
    const existing =
      (await this.findPending(orderId)) ??
      (await this.db.query.payments.findFirst({
        where: and(
          eq(payments.providerPaymentId, result.providerPaymentId),
          eq(payments.orderId, orderId),
        ),
      }));
    if (!existing) {
      this.logger.warn(
        `Cobrança do pedido ${orderId} não gravada (conflito sem cobrança visível).`,
      );
      throw pixError('PIX_UNAVAILABLE');
    }
    if (existing.method !== 'pix') throw pixError('PAYMENT_IN_PROGRESS');
    return { charge: await this.withOrder(existing), created: false };
  }

  /** Cobrança Pix mais recente do pedido (`GET /pix`), conferida no Mercado Pago como abaixo. */
  async getCharge(orderId: string): Promise<PixChargeDto> {
    const { payment, order } = await this.latestChecked(
      orderId,
      'pix',
      'Cobrança Pix não encontrada.',
    );
    return toDto(payment, order);
  }

  /** Cobrança mais recente do pedido, de qualquer meio (`GET /payment`, spec-045). */
  async getLatestCharge(orderId: string): Promise<PaymentChargeDto> {
    const { payment, order } = await this.latestChecked(orderId, null, 'Cobrança não encontrada.');
    if (payment.method === 'credit_card') return toCardDto(payment, order, null);
    return { method: 'pix', ...toDto(payment, order) };
  }

  /**
   * Cobrança mais recente do pedido (só do `method` pedido, se vier). Se ela está PENDING e o
   * pedido PENDING_PAYMENT, consulta o Mercado Pago no máximo uma vez a cada 20 s por pedido: a
   * reserva da vez é um UPDATE atômico de `last_checked_at`, e só quem recebeu a linha consulta.
   * Falha do provedor não vira erro. Cobrança com id antigo (numérico, de antes da API de Orders)
   * não é consultada: só log. No cartão ainda sem order, a consulta é a busca pela referência
   * (spec-045): ela recupera a cobrança ou, passado o prazo, libera o pedido.
   */
  private async latestChecked(
    orderId: string,
    method: PaymentMethod | null,
    notFound: string,
  ): Promise<{ payment: PaymentRow; order: { status: OrderStatus; expiresAt: Date } }> {
    let payment = await this.latest(orderId, method);
    if (!payment) throw new NotFoundException(notFound);
    let order = await this.orderOf(payment);

    if (this.provider && payment.status === 'PENDING' && order.status === 'PENDING_PAYMENT') {
      const reserved = await this.db
        .update(payments)
        .set({ lastCheckedAt: sql`now()` })
        .where(
          and(
            eq(payments.id, payment.id),
            eq(payments.status, 'PENDING'),
            sql`(${payments.lastCheckedAt} IS NULL OR ${payments.lastCheckedAt} < now() - make_interval(secs => ${ON_DEMAND_CHECK_SECONDS}))`,
          ),
        )
        .returning({ id: payments.id });
      const { providerPaymentId } = payment;
      const legacy = !isOrderId(providerPaymentId) && !isOrderlessMarker(providerPaymentId);
      if (reserved.length > 0 && legacy) {
        this.logger.warn(
          `Verificação do pagamento ${payment.id} pulada: id do provedor não é de order.`,
        );
      } else if (reserved.length > 0) {
        try {
          await this.transition.sync(providerPaymentId);
        } catch (err) {
          this.logger.warn(
            `Verificação do pagamento do pedido ${orderId} falhou: ${(err as Error).message}`,
          );
        }
        payment = (await this.latest(orderId, method)) ?? payment;
        order = await this.orderOf(payment);
      }
    }
    return { payment, order };
  }

  /** Cancela no Mercado Pago um Pix que não foi gravado. Ids no log, nunca dados do cliente. */
  private async cancelOrphan(orderId: string, providerPaymentId: string): Promise<void> {
    try {
      const remote = await this.provider?.cancelPayment(providerPaymentId);
      if (remote && remote.status !== 'canceled') {
        this.logger.warn(
          `Pix ${providerPaymentId} do pedido ${orderId} não gravado ficou "${remote.status}" ao cancelar.`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `Cancelamento do Pix ${providerPaymentId} falhou (pedido ${orderId}, não gravado): ${(err as Error).message}`,
      );
    }
  }

  private findPending(orderId: string) {
    return this.db.query.payments.findFirst({
      where: and(eq(payments.orderId, orderId), eq(payments.status, 'PENDING')),
    });
  }

  private latest(orderId: string, method: PaymentMethod | null) {
    return this.db.query.payments.findFirst({
      where: method
        ? and(eq(payments.orderId, orderId), eq(payments.method, method))
        : eq(payments.orderId, orderId),
      orderBy: [desc(payments.createdAt)],
    });
  }

  private async orderOf(payment: PaymentRow): Promise<{ status: OrderStatus; expiresAt: Date }> {
    const order = await this.db.query.orders.findFirst({
      where: eq(orders.id, payment.orderId),
      columns: { status: true, expiresAt: true },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    return order;
  }

  private async withOrder(payment: PaymentRow): Promise<PixChargeDto> {
    return toDto(payment, await this.orderOf(payment));
  }
}

/** Primeiro nome do cliente para o Mercado Pago (`payer.first_name`). */
function firstName(customerName: string): string {
  return customerName.trim().split(/\s+/)[0] ?? '';
}

function toDto(payment: PaymentRow, order: { status: OrderStatus; expiresAt: Date }): PixChargeDto {
  return {
    orderId: payment.orderId,
    orderStatus: order.status,
    status: payment.status,
    amountCents: payment.amountCents,
    qrCode: payment.qrCode ?? '',
    qrCodeBase64: payment.qrCodeBase64 ?? '',
    // Prazo para pagar é o do pedido (contrato); a validade no provedor fica em payments.expires_at.
    expiresAt: order.expiresAt.toISOString(),
  };
}
