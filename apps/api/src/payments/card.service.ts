import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, count, eq, inArray, notLike, sql } from 'drizzle-orm';
import {
  CARD_MAX_ATTEMPTS,
  type CardChargeDto,
  type CardPaymentRequest,
  type OrderStatus,
  type PaymentOptionsDto,
} from '@otilc/shared';
import { ENV, pixConfig, type Env } from '../config/env';
import { DB, type Database } from '../db/client';
import { orders, paymentAlerts, payments } from '../db/schema';
import {
  ORDERLESS_PATTERN,
  cardIdempotencyKey,
  cardReference,
  orderlessMarker,
} from './card-attempt';
import { toCardDto } from './card-charge-dto';
import { cardError } from './card-errors';
import {
  ChargeCreationGate,
  PIX_CREATE_CONCURRENCY,
  chargeCreateLockKey,
} from './charge-creation-gate';
import {
  PIX_PROVIDER,
  PixProviderError,
  type CreatedCardPayment,
  type PixProvider,
} from './mercadopago.client';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { PaymentTransitionService } from './payment-transition.service';

type PaymentRow = typeof payments.$inferSelect;

/** Cobrança gravada sob a trava, com os dados do pedido que a chamada ao Mercado Pago usa. */
interface OpenedAttempt {
  paymentId: string;
  order: { number: number; totalCents: number; customerEmail: string };
}

interface CurrentCharge {
  payment: PaymentRow;
  order: { status: OrderStatus; expiresAt: Date };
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

  /**
   * Grava a cobrança, chama o Mercado Pago e aplica a resposta, nesta ordem. A linha PENDING é
   * commitada antes da chamada: se a resposta se perder ou a API cair no meio, ela bloqueia outra
   * cobrança do pedido, e a busca pela referência recupera a order (spec-045, decisões 22 a 25).
   */
  private async createNow(orderId: string, input: CardPaymentRequest): Promise<CardChargeDto> {
    const provider = this.provider;
    if (!provider) throw cardError('CARD_UNAVAILABLE');

    const { paymentId, order } = await this.openAttempt(orderId, input);
    let remote: CreatedCardPayment | null = null;
    try {
      remote = await provider.createCardPayment({
        reference: cardReference(paymentId),
        orderNumber: order.number,
        amountCents: order.totalCents,
        payerEmail: order.customerEmail,
        token: input.token,
        paymentMethodId: input.paymentMethodId,
        installments: input.installments,
        identification: input.payer.identification,
        deviceId: input.deviceId ?? null,
        idempotencyKey: cardIdempotencyKey(paymentId),
      });
    } catch (err) {
      // Só a mensagem do cliente, que nunca traz o corpo, o token nem o documento.
      this.logger.warn(`Falha ao criar o cartão do pedido ${orderId}: ${(err as Error).message}`);
      if (err instanceof PixProviderError && err.noOrder && (await this.closeRefused(paymentId))) {
        throw cardError('CARD_UNAVAILABLE');
      }
      // Sem resposta confiável o cartão pode ter sido cobrado: a cobrança segue PENDING.
    }

    if (remote) await this.applyResponse(orderId, paymentId, remote);
    return this.result(orderId, paymentId, remote?.challengeUrl ?? null);
  }

  /** Sob a trava do pedido, confere tudo e grava a cobrança PENDING, ainda sem id de order. */
  private openAttempt(orderId: string, input: CardPaymentRequest): Promise<OpenedAttempt> {
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${chargeCreateLockKey(orderId)}, 0))`,
      );
      const pending = await tx.query.payments.findFirst({
        where: and(eq(payments.orderId, orderId), eq(payments.status, 'PENDING')),
        columns: { method: true },
      });
      // Um cartão que entrou por outra instância e ainda não tem resultado.
      if (pending?.method === 'credit_card') throw cardError('PAYMENT_IN_PROGRESS');
      if ((await this.cardAttempts(tx, orderId)) >= CARD_MAX_ATTEMPTS) {
        throw cardError('CARD_ATTEMPTS_EXCEEDED');
      }
      const before = await tx.query.orders.findFirst({
        where: eq(orders.id, orderId),
        columns: { status: true, expiresAt: true },
      });
      // Quem esperou a trava não cancela o Pix de um pedido que já não pode ser pago.
      if (!isPayable(before)) throw cardError('ORDER_NOT_PAYABLE');
      if (pending) {
        // O QR do Pix deixa de ser pagável antes de o cartão ser cobrado: sem cobrança dupla. Só
        // quem vai criar a cobrança cancela, sob a trava, então nenhum Pix novo entra no meio. A
        // transação até aqui só leu: o cancelamento trava pedido e cobrança na própria transação.
        const result = await this.reconciliation.cancelPendingCharge(orderId, 'pix');
        if (result === 'approved') throw cardError('ORDER_NOT_PAYABLE');
        if (result !== 'cancelled' && result !== 'no_charge') throw cardError('CARD_UNAVAILABLE');
      }

      // O pedido é lido aqui, travado, depois do cancelamento: o webhook, o `GET /payment` e a
      // conciliação não usam a trava consultiva e podem ter acabado de pagá-lo pelo Pix. `no_charge`
      // também acontece nesse caso, então só esta leitura libera a cobrança.
      const [order] = await tx
        .select({
          number: orders.number,
          status: orders.status,
          totalCents: orders.totalCents,
          expiresAt: orders.expiresAt,
          customerEmail: orders.customerEmail,
        })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for('update');
      if (!order) throw new NotFoundException('Pedido não encontrado.');
      if (!isPayable(order)) throw cardError('ORDER_NOT_PAYABLE');

      const paymentId = randomUUID();
      const [row] = await tx
        .insert(payments)
        .values({
          id: paymentId,
          orderId,
          method: 'credit_card',
          providerPaymentId: orderlessMarker(paymentId),
          status: 'PENDING',
          amountCents: order.totalCents,
          installments: input.installments,
          cardBrand: input.paymentMethodId,
          cardLastFour: input.lastFourDigits ?? null,
          expiresAt: order.expiresAt,
          // A hora de agora, não a do início da transação, que pode ter esperado a trava e o
          // cancelamento do Pix: é dela que conta o prazo da tentativa sem resposta.
          createdAt: sql`clock_timestamp()`,
        })
        .onConflictDoNothing()
        .returning({ id: payments.id });
      if (!row) throw cardError('PAYMENT_IN_PROGRESS');
      return { paymentId, order };
    });
  }

  /**
   * Encerra a tentativa que o Mercado Pago recusou sem criar order. A linha fica, CANCELLED e sem
   * id: não conta no limite, a conciliação não a busca, e um webhook inesperado ainda a encontra.
   * `false` se alguém já achou uma order para ela.
   */
  private async closeRefused(paymentId: string): Promise<boolean> {
    const closed = await this.db
      .update(payments)
      .set({ status: 'CANCELLED', updatedAt: new Date() })
      .where(
        and(
          eq(payments.id, paymentId),
          eq(payments.status, 'PENDING'),
          eq(payments.providerPaymentId, orderlessMarker(paymentId)),
        ),
      )
      .returning({ id: payments.id });
    return closed.length > 0;
  }

  /**
   * Grava o id da order e aplica o resultado pela mesma transição do webhook, sem transação aberta.
   * Se falhar, a cobrança segue PENDING, e o webhook ou a conciliação aplicam o resultado depois.
   */
  private async applyResponse(
    orderId: string,
    paymentId: string,
    remote: CreatedCardPayment,
  ): Promise<void> {
    this.logger.log(
      `Cartão do pedido ${orderId}: order ${remote.id} criada com "${remote.status}/${remote.statusDetail ?? ''}".`,
    );
    try {
      if (await this.transition.adoptOrder(paymentId, remote, remote)) {
        await this.transition.syncFrom(remote);
      }
    } catch (err) {
      this.logger.warn(
        `Transição do cartão ${remote.id} do pedido ${orderId} falhou: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Resposta do `POST /card` pelo estado que ficou no banco. O pedido que esta cobrança pagou é
   * sucesso, mesmo que o prazo tenha passado até a gravação: o Mercado Pago aprovou antes dele.
   */
  private async result(
    orderId: string,
    paymentId: string,
    challengeUrl: string | null,
  ): Promise<CardChargeDto> {
    let current = await this.current(orderId, paymentId);
    if (!isPayable(current.order) && !(await this.paidBy(current))) {
      // Pedido vencido, pago por outro meio ou cancelado durante a chamada: a cobrança que ficou em
      // análise é cancelada no Mercado Pago (falha só vai para o log; a conciliação confere depois).
      const outcome = await this.reconciliation.cancelPendingCharge(orderId, 'credit_card');
      // O cancelamento pode descobrir que o cartão foi aprovado dentro do prazo e pagar o pedido.
      if (outcome === 'approved') current = await this.current(orderId, paymentId);
      if (!(await this.paidBy(current))) throw cardError('ORDER_NOT_PAYABLE');
    }
    return toCardDto(current.payment, current.order, challengeUrl);
  }

  private async current(orderId: string, paymentId: string): Promise<CurrentCharge> {
    const payment = await this.db.query.payments.findFirst({ where: eq(payments.id, paymentId) });
    const order = await this.db.query.orders.findFirst({
      where: eq(orders.id, orderId),
      columns: { status: true, expiresAt: true },
    });
    if (!payment || !order) throw new NotFoundException('Pedido não encontrado.');
    return { payment, order };
  }

  /** O pedido está pago por esta cobrança: aprovada e sem alerta de dinheiro que não o pagou. */
  private async paidBy({ payment, order }: CurrentCharge): Promise<boolean> {
    if (payment.status !== 'APPROVED') return false;
    if (order.status !== 'PAID' && order.status !== 'SHIPPED') return false;
    const unpaid = await this.db.query.paymentAlerts.findFirst({
      where: and(
        eq(paymentAlerts.paymentId, payment.id),
        inArray(paymentAlerts.alert, ['AMOUNT_MISMATCH', 'PAID_AFTER_EXPIRY', 'DUPLICATE_PAYMENT']),
      ),
      columns: { id: true },
    });
    return !unpaid;
  }

  private enabled(): boolean {
    return pixConfig(this.env) !== null && this.provider !== null;
  }

  /** Tentativas que contam no limite: só as que tiveram order no Mercado Pago. */
  private async cardAttempts(db: Pick<Database, 'select'>, orderId: string): Promise<number> {
    const [{ attempts }] = await db
      .select({ attempts: count() })
      .from(payments)
      .where(
        and(
          eq(payments.orderId, orderId),
          eq(payments.method, 'credit_card'),
          notLike(payments.providerPaymentId, ORDERLESS_PATTERN),
        ),
      );
    return attempts;
  }
}
