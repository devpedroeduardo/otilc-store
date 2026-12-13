import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, count, eq, sql } from 'drizzle-orm';
import {
  CARD_MAX_ATTEMPTS,
  type CardChargeDto,
  type CardPaymentRequest,
  type PaymentOptionsDto,
} from '@otilc/shared';
import { ENV, pixConfig, type Env } from '../config/env';
import { DB, type Database } from '../db/client';
import { orders, payments } from '../db/schema';
import { toCardDto } from './card-charge-dto';
import { cardError } from './card-errors';
import {
  ChargeCreationGate,
  PIX_CREATE_CONCURRENCY,
  chargeCreateLockKey,
} from './charge-creation-gate';
import { PIX_PROVIDER, type CreatedCardPayment, type PixProvider } from './mercadopago.client';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { PaymentTransitionService } from './payment-transition.service';

type PaymentRow = typeof payments.$inferSelect;

/** Resultado da gravação feita sob a trava do pedido. */
interface Recorded {
  paymentId: string;
  remote: CreatedCardPayment;
  /** O pedido ainda podia ser pago quando a cobrança foi gravada. */
  payable: boolean;
}

function isPayable(order: { status: string; expiresAt: Date } | undefined): boolean {
  return order?.status === 'PENDING_PAYMENT' && order.expiresAt.getTime() > Date.now();
}

/**
 * Cobrança no cartão de crédito (spec-045, docs/api/pagamentos.md). O valor é sempre
 * `orders.total_cents` e o e-mail do pagador é o do pedido; do navegador vêm só o token do Brick,
 * a bandeira, as parcelas, o documento e o device ID, e só bandeira, parcelas e últimos 4 dígitos
 * são gravados. A resposta do Mercado Pago passa pela mesma transição do webhook, depois do commit.
 */
@Injectable()
export class CardService {
  private readonly logger = new Logger(CardService.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    @Inject(PIX_PROVIDER) private readonly provider: PixProvider | null,
    @Inject(PaymentTransitionService) private readonly transition: PaymentTransitionService,
    @Inject(PaymentReconciliationService)
    private readonly reconciliation: PaymentReconciliationService,
    @Inject(ChargeCreationGate) private readonly gate: ChargeCreationGate,
  ) {}

  /** Meios de pagamento do pedido, sem chamar o Mercado Pago. */
  async options(orderId: string): Promise<PaymentOptionsDto> {
    const order = await this.db.query.orders.findFirst({
      where: eq(orders.id, orderId),
      columns: { id: true, status: true, totalCents: true, expiresAt: true },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    const enabled = this.enabled();
    const attempts = await this.cardAttempts(this.db, orderId);
    return {
      orderId: order.id,
      orderStatus: order.status,
      amountCents: order.totalCents,
      expiresAt: order.expiresAt.toISOString(),
      pix: { enabled },
      card: {
        enabled,
        maxInstallments: this.env.MP_MAX_INSTALLMENTS,
        attemptsLeft: Math.max(0, CARD_MAX_ATTEMPTS - attempts),
      },
    };
  }

  /**
   * Cobra o pedido no cartão. A criação usa a trava consultiva e as filas da criação do Pix: as
   * duas nunca correm ao mesmo tempo para o mesmo pedido, e o limite de tentativas vale sob
   * concorrência. Sob a trava, depois de conferir as tentativas, um Pix PENDING do pedido é
   * cancelado no Mercado Pago antes da cobrança, sem nenhuma linha de estoque travada.
   */
  async createCharge(orderId: string, input: CardPaymentRequest): Promise<CardChargeDto> {
    if (!this.enabled()) throw cardError('CARD_UNAVAILABLE');
    if (input.installments > this.env.MP_MAX_INSTALLMENTS) {
      throw cardError('INSTALLMENTS_NOT_ALLOWED');
    }
    const order = await this.db.query.orders.findFirst({
      where: eq(orders.id, orderId),
      columns: { id: true, status: true, expiresAt: true },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    if (!isPayable(order)) throw cardError('ORDER_NOT_PAYABLE');

    const pending = await this.db.query.payments.findFirst({
      where: and(eq(payments.orderId, orderId), eq(payments.status, 'PENDING')),
      columns: { method: true },
    });
    if (pending?.method === 'credit_card') throw cardError('PAYMENT_IN_PROGRESS');
    // Atalho sem efeito colateral; a checagem que vale é a de `createNow`, sob a trava.
    if ((await this.cardAttempts(this.db, orderId)) >= CARD_MAX_ATTEMPTS) {
      throw cardError('CARD_ATTEMPTS_EXCEEDED');
    }

    return this.gate.run(
      orderId,
      () => this.createNow(orderId, input),
      () => {
        this.logger.warn(
          `Cartão do pedido ${orderId} recusado: ${PIX_CREATE_CONCURRENCY} criações em andamento.`,
        );
        return cardError('CARD_UNAVAILABLE');
      },
    );
  }

  private async createNow(orderId: string, input: CardPaymentRequest): Promise<CardChargeDto> {
    const provider = this.provider;
    if (!provider) throw cardError('CARD_UNAVAILABLE');

    const recorded = await this.db.transaction(async (tx): Promise<Recorded> => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${chargeCreateLockKey(orderId)}, 0))`,
      );
      const order = await tx.query.orders.findFirst({
        where: eq(orders.id, orderId),
        columns: {
          id: true,
          number: true,
          status: true,
          totalCents: true,
          expiresAt: true,
          customerEmail: true,
        },
      });
      if (!order) throw new NotFoundException('Pedido não encontrado.');
      if (!isPayable(order)) throw cardError('ORDER_NOT_PAYABLE');
      const pending = await tx.query.payments.findFirst({
        where: and(eq(payments.orderId, orderId), eq(payments.status, 'PENDING')),
        columns: { method: true },
      });
      // Um cartão que entrou por outra instância e ainda não tem resultado.
      if (pending?.method === 'credit_card') throw cardError('PAYMENT_IN_PROGRESS');
      const attempts = await this.cardAttempts(tx, orderId);
      if (attempts >= CARD_MAX_ATTEMPTS) throw cardError('CARD_ATTEMPTS_EXCEEDED');
      if (pending) {
        // O QR do Pix deixa de ser pagável antes de o cartão ser cobrado: sem cobrança dupla. Só
        // quem vai criar a cobrança cancela, sob a trava, então nenhum Pix novo entra no meio. A
        // transação até aqui só leu: o cancelamento trava pedido e cobrança na própria transação.
        const result = await this.reconciliation.cancelPendingCharge(orderId, 'pix');
        if (result === 'approved') throw cardError('ORDER_NOT_PAYABLE');
        if (result !== 'cancelled' && result !== 'no_charge') throw cardError('CARD_UNAVAILABLE');
      }

      let remote: CreatedCardPayment;
      try {
        remote = await provider.createCardPayment({
          orderId,
          orderNumber: order.number,
          amountCents: order.totalCents,
          payerEmail: order.customerEmail,
          token: input.token,
          paymentMethodId: input.paymentMethodId,
          installments: input.installments,
          identification: input.payer.identification,
          deviceId: input.deviceId ?? null,
          idempotencyKey: `otilc-card-${orderId}-${attempts + 1}`,
        });
      } catch (err) {
        // Só a mensagem do cliente, que nunca traz o corpo, o token nem o documento.
        this.logger.warn(`Falha ao criar o cartão do pedido ${orderId}: ${(err as Error).message}`);
        throw cardError('CARD_UNAVAILABLE');
      }

      // Pedido travado (pedido → cobrança, a ordem do `PaymentTransitionService`), como no Pix. A
      // cobrança entra mesmo que o pedido tenha deixado de ser pagável durante a chamada: o cartão
      // pode ter sido cobrado, e a transição decide (PAID_AFTER_EXPIRY ou DUPLICATE_PAYMENT).
      const [locked] = await tx
        .select({ status: orders.status, expiresAt: orders.expiresAt })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for('update');
      const [row] = await tx
        .insert(payments)
        .values({
          orderId,
          method: 'credit_card',
          providerPaymentId: remote.id,
          status: 'PENDING',
          amountCents: order.totalCents,
          installments: input.installments,
          cardBrand: remote.cardBrand,
          cardLastFour: remote.cardLastFour ?? input.lastFourDigits ?? null,
          expiresAt: order.expiresAt,
        })
        .onConflictDoNothing()
        .returning({ id: payments.id });
      if (!row) {
        this.logger.warn(
          `Cartão do pedido ${orderId} não gravado: order ${remote.id} já tem cobrança.`,
        );
        throw cardError('CARD_UNAVAILABLE');
      }
      return { paymentId: row.id, remote, payable: isPayable(locked) };
    });

    const { paymentId, remote } = recorded;
    this.logger.log(
      `Cartão do pedido ${orderId}: order ${remote.id} criada com "${remote.status}/${remote.statusDetail ?? ''}".`,
    );
    // A mesma transição do webhook, já sem transação aberta. Se falhar, a cobrança fica PENDING e
    // o webhook ou a conciliação aplicam o resultado depois.
    try {
      await this.transition.syncFrom(remote);
    } catch (err) {
      this.logger.warn(
        `Transição do cartão ${remote.id} do pedido ${orderId} falhou: ${(err as Error).message}`,
      );
    }

    if (!recorded.payable) {
      // Pedido vencido, pago ou cancelado durante a chamada: a cobrança que ficou em análise é
      // cancelada no Mercado Pago (falha só vai para o log; a conciliação confere depois).
      await this.reconciliation.cancelPendingCharge(orderId, 'credit_card');
      throw cardError('ORDER_NOT_PAYABLE');
    }

    const payment = await this.db.query.payments.findFirst({ where: eq(payments.id, paymentId) });
    const order = await this.db.query.orders.findFirst({
      where: eq(orders.id, orderId),
      columns: { status: true, expiresAt: true },
    });
    if (!payment || !order) throw new NotFoundException('Pedido não encontrado.');
    return toCardDto(payment as PaymentRow, order, remote.challengeUrl);
  }

  private enabled(): boolean {
    return pixConfig(this.env) !== null && this.provider !== null;
  }

  private async cardAttempts(db: Pick<Database, 'select'>, orderId: string): Promise<number> {
    const [{ attempts }] = await db
      .select({ attempts: count() })
      .from(payments)
      .where(and(eq(payments.orderId, orderId), eq(payments.method, 'credit_card')));
    return attempts;
  }
}
