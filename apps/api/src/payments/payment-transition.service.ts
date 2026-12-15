import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, inArray, isNotNull, like, ne, sql } from 'drizzle-orm';
import { DB, type Database } from '../db/client';
import { EmailOutboxService } from '../email/email-outbox.service';
import { orders, paymentAlert, paymentAlerts, paymentNotifications, payments } from '../db/schema';
import { applyStockEffect, stockEffects } from '../orders/order-stock';
import {
  ORDERLESS_HOLD_SECONDS,
  ORDERLESS_PATTERN,
  cardReference,
  isOrderlessMarker,
  orderlessMarker,
  paymentIdFromMarker,
  paymentIdFromReference,
} from './card-attempt';
import { isKnownDeclineDetail, toDeclineCode } from './card-decline';
import {
  PIX_PROVIDER,
  PixProviderError,
  isReversal,
  toChargeStatus,
  type PixProvider,
  type ProviderPayment,
} from './mercadopago.client';

export type SyncOutcome =
  | 'duplicate'
  | 'unknown_payment'
  | 'order_not_found'
  | 'attempt_released'
  | 'unknown_status'
  | 'pending_unclassified'
  | 'updated'
  | 'paid'
  | 'already_approved'
  | 'paid_after_expiry'
  | 'amount_mismatch'
  | 'duplicate_payment'
  | 'payment_reversed';

type PaymentAlert = (typeof paymentAlert.enumValues)[number];

/**
 * Pagamento aprovado que não pagou o pedido ganha um alerta; o estorno é manual. Os alertas se
 * acumulam em `payment_alerts` (um de cada tipo por pagamento) e nenhum apaga ou substitui outro.
 */
const alertFor: Partial<Record<SyncOutcome, PaymentAlert>> = {
  amount_mismatch: 'AMOUNT_MISMATCH',
  paid_after_expiry: 'PAID_AFTER_EXPIRY',
  duplicate_payment: 'DUPLICATE_PAYMENT',
};

/**
 * Espera até a conciliação buscar de novo a order de uma tentativa liberada, ou conferir um cartão
 * em análise que não pôde voltar a PENDING. As esperas seguintes usam o backoff da conciliação.
 */
const WATCH_DELAY = sql`now() + interval '5 minutes'`;

const sell = stockEffects['PENDING_PAYMENT>PAID']!;

/**
 * A única transição de status por pagamento, usada pelo webhook, pela resposta da criação no cartão
 * (spec-045), pela verificação sob demanda, pela conciliação periódica e pelo cancelamento da
 * cobrança de pedido expirado.
 *
 * O status vem sempre da consulta ao Mercado Pago, feita fora da transação; o corpo do webhook
 * nunca é usado. Dentro da transação, trava o pedido, depois a cobrança, depois as variações
 * (`applyStockEffect`): a mesma ordem do job de expiração e do painel, sem deadlock com eles.
 * A mudança para PAID é condicional (`WHERE status = 'PENDING_PAYMENT'`) e acontece uma vez só.
 * Repetir a mesma consulta não grava nem registra no log nada de novo.
 */
@Injectable()
export class PaymentTransitionService {
  private readonly logger = new Logger(PaymentTransitionService.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PIX_PROVIDER) private readonly provider: PixProvider | null,
    @Inject(EmailOutboxService) private readonly email: EmailOutboxService,
  ) {}

  /**
   * Sincroniza a cobrança `providerPaymentId` com o Mercado Pago. Com `requestId` (webhook), o
   * registro da notificação entra na mesma transação: se algo falhar, nada fica gravado e o
   * reenvio é processado normalmente; se o `requestId` já existir, nada é reprocessado.
   *
   * Cobrança no cartão ainda sem id de order (spec-045): o marcador leva à busca pela referência, e
   * a notificação de uma order que a loja não conhece pode ser justamente a dela.
   */
  async sync(providerPaymentId: string, requestId?: string): Promise<SyncOutcome> {
    if (isOrderlessMarker(providerPaymentId)) {
      return this.recover(paymentIdFromMarker(providerPaymentId));
    }
    const local = await this.findLocal(providerPaymentId);
    if (!local) {
      const outcome = await this.recoverUnknown(providerPaymentId, requestId);
      if (outcome === 'unknown_payment') this.logUnknown(providerPaymentId);
      return outcome;
    }
    if (!this.provider) throw new PixProviderError('Pix desligado.');
    const remote = await this.provider.getPayment(providerPaymentId);
    return this.apply(local, remote, requestId);
  }

  /**
   * Dá à cobrança no cartão o id da order que o Mercado Pago criou para ela, com o pedido travado.
   * A resposta do `POST /card`, o webhook, o `GET /payment` e a conciliação podem chegar juntos: a
   * troca só vale enquanto o marcador está lá, e quem perde segue com o id que já foi gravado.
   * `card` são a bandeira e os dígitos da resposta da criação. `false` se a cobrança é de outra
   * order.
   *
   * Uma tentativa já liberada (CANCELLED) cuja order aparece em análise volta a PENDING, e bloqueia
   * o pedido de novo. Se outra cobrança já está PENDING, o índice único não deixa: ela segue
   * CANCELLED, e a conciliação a acompanha até o Mercado Pago decidir.
   */
  async adoptOrder(
    paymentId: string,
    remote: ProviderPayment,
    card?: { cardBrand: string; cardLastFour: string | null },
  ): Promise<boolean> {
    if (remote.externalReference !== cardReference(paymentId)) {
      this.logger.error(`A order ${remote.id} não é da cobrança ${paymentId}; nada gravado.`);
      return false;
    }
    return this.db.transaction(async (tx) => {
      const charge = await tx.query.payments.findFirst({
        where: eq(payments.id, paymentId),
        columns: { orderId: true },
      });
      if (!charge) return false;
      await tx
        .select({ id: orders.id })
        .from(orders)
        .where(eq(orders.id, charge.orderId))
        .for('update');
      const [current] = await tx
        .select({ status: payments.status })
        .from(payments)
        .where(eq(payments.id, paymentId))
        .for('update');

      const late =
        current.status === 'CANCELLED' &&
        toChargeStatus(remote.status, remote.statusDetail) === 'PENDING';
      const other = late
        ? await tx.query.payments.findFirst({
            where: and(
              eq(payments.orderId, charge.orderId),
              eq(payments.status, 'PENDING'),
              ne(payments.id, paymentId),
            ),
            columns: { id: true },
          })
        : undefined;
      const [adopted] = await tx
        .update(payments)
        .set({
          providerPaymentId: remote.id,
          ...(late && !other ? { status: 'PENDING' as const } : {}),
          ...(late && other ? { nextCheckAt: WATCH_DELAY } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(payments.id, paymentId),
            eq(payments.providerPaymentId, orderlessMarker(paymentId)),
          ),
        )
        .returning({ id: payments.id });
      if (card) {
        await tx
          .update(payments)
          .set({
            cardBrand: card.cardBrand,
            ...(card.cardLastFour ? { cardLastFour: card.cardLastFour } : {}),
          })
          .where(and(eq(payments.id, paymentId), eq(payments.providerPaymentId, remote.id)));
      }
      if (adopted) return true;
      const row = await tx.query.payments.findFirst({
        where: eq(payments.id, paymentId),
        columns: { providerPaymentId: true },
      });
      if (row?.providerPaymentId === remote.id) return true;
      this.logger.error(
        `A cobrança ${paymentId} já é da order ${row?.providerPaymentId}; a ${remote.id} não foi gravada.`,
      );
      return false;
    });
  }

  /**
   * Busca no Mercado Pago a order de uma cobrança sem id e aplica o estado dela. Sem order, a
   * cobrança PENDING é liberada depois de `ORDERLESS_HOLD_SECONDS`; antes disso, segue bloqueando o
   * pedido. Falha ou resposta ambígua da busca não libera nada: lança, e quem chama decide.
   */
  private async recover(paymentId: string): Promise<SyncOutcome> {
    const local = await this.db.query.payments.findFirst({
      where: eq(payments.id, paymentId),
      columns: { id: true, orderId: true, providerPaymentId: true, createdAt: true },
    });
    if (!local) return 'unknown_payment';
    // Recuperada por outro caminho entre a leitura de quem chamou e esta.
    if (!isOrderlessMarker(local.providerPaymentId)) return this.sync(local.providerPaymentId);
    if (!this.provider) throw new PixProviderError('Pix desligado.');

    const id = await this.provider.findOrderId(cardReference(local.id), local.createdAt);
    if (!id) return (await this.release(local)) ? 'attempt_released' : 'order_not_found';
    return this.adoptAndApply(local, await this.provider.getPayment(id));
  }

  /**
   * Notificação de uma order que a loja não conhece. Só consulta o Mercado Pago se há cobrança no
   * cartão sem id; se a order não é de nenhuma delas, segue desconhecida, como antes.
   */
  private async recoverUnknown(orderId: string, requestId?: string): Promise<SyncOutcome> {
    if (!this.provider) return 'unknown_payment';
    const orderless = await this.db.query.payments.findFirst({
      where: and(
        inArray(payments.status, ['PENDING', 'CANCELLED']),
        // Corta o histórico pelo índice (status, created_at); o webhook não é reenviado por tanto.
        gt(payments.createdAt, sql`now() - interval '30 days'`),
        like(payments.providerPaymentId, ORDERLESS_PATTERN),
      ),
      columns: { id: true },
    });
    if (!orderless) return 'unknown_payment';

    const remote = await this.provider.getPayment(orderId).catch((err: unknown) => {
      if (err instanceof PixProviderError && err.notFound) return null;
      throw err;
    });
    const paymentId = paymentIdFromReference(remote?.externalReference ?? null);
    if (!remote || !paymentId) return 'unknown_payment';
    const local = await this.db.query.payments.findFirst({
      where: eq(payments.id, paymentId),
      columns: { id: true, orderId: true },
    });
    if (!local) return 'unknown_payment';
    return this.adoptAndApply(local, remote, requestId);
  }

  private async adoptAndApply(
    local: { id: string; orderId: string },
    remote: ProviderPayment,
    requestId?: string,
  ): Promise<SyncOutcome> {
    if (!(await this.adoptOrder(local.id, remote))) {
      throw new PixProviderError(`A order ${remote.id} não é da cobrança ${local.id}.`);
    }
    this.logger.log(`Cartão do pedido ${local.orderId}: order ${remote.id} recuperada.`);
    return this.apply(local, remote, requestId);
  }

  /**
   * Libera o pedido de uma tentativa que o Mercado Pago diz não conhecer: CANCELLED, sem id. A
   * conciliação ainda busca a order por `RELEASED_WATCH_HOURS`, e uma que apareça depois paga o
   * pedido ou gera alerta. `false` se ela ainda está no prazo ou já não espera order.
   */
  private async release(local: { id: string; orderId: string }): Promise<boolean> {
    const [released] = await this.db
      .update(payments)
      .set({
        status: 'CANCELLED',
        checkFailures: 0,
        nextCheckAt: WATCH_DELAY,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(payments.id, local.id),
          eq(payments.status, 'PENDING'),
          eq(payments.providerPaymentId, orderlessMarker(local.id)),
          sql`${payments.createdAt} <= now() - make_interval(secs => ${ORDERLESS_HOLD_SECONDS})`,
        ),
      )
      .returning({ id: payments.id });
    if (!released) return false;
    this.logger.warn(
      `Cartão do pedido ${local.orderId}: o Mercado Pago não tem order da cobrança ${local.id}; pedido liberado.`,
    );
    return true;
  }

  /**
   * Como `sync`, mas com o pagamento que o Mercado Pago já devolveu (ex.: resposta do
   * cancelamento), sem consultar de novo. Também roda fora de qualquer transação do chamador.
   */
  async syncFrom(remote: ProviderPayment): Promise<SyncOutcome> {
    const local = await this.findLocal(remote.id);
    if (!local) {
      this.logUnknown(remote.id);
      return 'unknown_payment';
    }
    return this.apply(local, remote);
  }

  private findLocal(providerPaymentId: string) {
    return this.db.query.payments.findFirst({
      where: eq(payments.providerPaymentId, providerPaymentId),
      columns: { id: true, orderId: true },
    });
  }

  /**
   * Pagamento que não é da loja, ou notificação que chegou antes de a cobrança ser gravada. Nada é
   * registrado: o reenvio do mesmo `x-request-id` ainda pode ser processado.
   */
  private logUnknown(providerPaymentId: string): void {
    this.logger.warn(`Notificação de pagamento desconhecido ${providerPaymentId}; ignorada.`);
  }

  private async apply(
    local: { id: string; orderId: string },
    remote: ProviderPayment,
    requestId?: string,
  ): Promise<SyncOutcome> {
    const providerPaymentId = remote.id;
    // Este processamento mudou o pedido para PAID: o e-mail de confirmação sai depois do commit.
    let paidNow = false;
    const result = await this.db.transaction(async (tx): Promise<SyncOutcome> => {
      if (requestId && !(await this.recordNotification(tx, requestId, providerPaymentId))) {
        return 'duplicate';
      }

      const [order] = await tx
        .select({
          id: orders.id,
          status: orders.status,
          totalCents: orders.totalCents,
          expiresAt: orders.expiresAt,
        })
        .from(orders)
        .where(eq(orders.id, local.orderId))
        .for('update');
      const [payment] = await tx
        .select({
          id: payments.id,
          status: payments.status,
          method: payments.method,
          checkFailures: payments.checkFailures,
          nextCheckAt: payments.nextCheckAt,
        })
        .from(payments)
        .where(eq(payments.id, local.id))
        .for('update');

      const status = toChargeStatus(remote.status, remote.statusDetail);
      const reversed = isReversal(remote.status, remote.statusDetail);
      // Cobrança PENDING com resposta sem classificação: a loja não sabe o que aconteceu, então
      // nada zera, venha de onde vier, e só a rodada de conciliação conta a falha (spec-028).
      const unclassified = !status && payment.status === 'PENDING';

      // O Mercado Pago respondeu: o pagamento existe e o backoff da conciliação recomeça do zero,
      // inclusive no teto (spec-020). Apagar `next_check_at` também invalida uma reivindicação em
      // andamento, cuja falha deixa de contar. O alerta RECONCILIATION_STOPPED fica como histórico.
      // Cobrança no cartão CANCELLED com a order ainda em análise (`adoptOrder`): segue acompanhada.
      const watched =
        payment.method === 'credit_card' && payment.status === 'CANCELLED' && status === 'PENDING';
      if (!unclassified && !watched && (payment.checkFailures > 0 || payment.nextCheckAt)) {
        await tx
          .update(payments)
          .set({ checkFailures: 0, nextCheckAt: null })
          .where(eq(payments.id, payment.id));
      }

      if (payment.status === 'APPROVED' && reversed) {
        // Estornado (todo ou em parte) ou contestado depois de pago: só alerta, o pedido não muda
        // (estorno manual). Um alerta anterior (ex.: PAID_AFTER_EXPIRY) fica gravado ao lado.
        if (status === 'REFUNDED') {
          await tx
            .update(payments)
            .set({ status: 'REFUNDED', updatedAt: new Date() })
            .where(eq(payments.id, payment.id));
        }
        await this.recordAlert(tx, {
          paymentId: payment.id,
          providerPaymentId,
          orderId: order.id,
          alert: 'PAYMENT_REVERSED',
        });
        return 'payment_reversed';
      }

      if (!status) {
        this.logger.warn(
          `Status "${remote.status}/${remote.statusDetail ?? ''}" sem efeito no pagamento ${providerPaymentId}; nada mudou.`,
        );
        // `charged_back/*` numa cobrança PENDING (spec-029) ou já REFUNDED (spec-032): grava só o
        // alerta. Cobrança, pedido e estoque não mudam; na PENDING, a conciliação conta a falha.
        // Na REFUNDED, o alerta resolvido não reabre e a contestação fica só no log acima.
        const refundedReversal = payment.status === 'REFUNDED' && reversed;
        if ((unclassified && reversed) || refundedReversal) {
          await this.recordAlert(tx, {
            paymentId: payment.id,
            providerPaymentId,
            orderId: order.id,
            alert: 'PAYMENT_REVERSED',
          });
        }
        if (refundedReversal) return 'payment_reversed';
        return unclassified ? 'pending_unclassified' : 'unknown_status';
      }

      const card = payment.method === 'credit_card';
      if (
        status === 'REJECTED' &&
        remote.statusDetail !== 'failed' &&
        !(card && isKnownDeclineDetail(remote.statusDetail))
      ) {
        // O alerta não guarda motivo: é neste log que aprendemos um detalhe novo do Mercado Pago.
        this.logger.warn(
          `Status "${remote.status}/${remote.statusDetail ?? ''}" com detalhe desconhecido no pagamento ${providerPaymentId}; classificado como REJECTED.`,
        );
      }

      if (status !== 'APPROVED') {
        // Só uma cobrança PENDING encerra por aqui. Nunca volta para PENDING (colidiria com uma
        // tentativa nova do mesmo pedido), e APPROVED ou REFUNDED não regridem com uma resposta
        // atrasada (ex.: `canceled` do cancelamento); APPROVED só vira REFUNDED pelo estorno, acima.
        if (payment.status !== 'PENDING' || status === 'PENDING') return 'updated';
        // Cartão recusado guarda só o código curto do motivo (spec-045); o detalhe cru fica no log.
        const declineCode =
          card && status === 'REJECTED' ? toDeclineCode(remote.statusDetail) : null;
        await tx
          .update(payments)
          .set({ status, declineCode, updatedAt: new Date() })
          .where(eq(payments.id, payment.id));
        if (declineCode) {
          this.logger.log(
            `Cartão ${providerPaymentId} do pedido ${order.id} recusado: "${remote.statusDetail ?? ''}" (${declineCode}).`,
          );
        }
        if (status === 'REFUNDED') {
          // Aprovado e estornado entre duas consultas: a loja nunca viu o pagamento, o pedido e o
          // estoque não mudam, e o dinheiro que entrou e saiu vira PAYMENT_REVERSED (spec-032).
          this.logger.warn(
            `Pagamento ${providerPaymentId} do pedido ${order.id} estornado antes de ser visto aprovado.`,
          );
          await this.recordAlert(tx, {
            paymentId: payment.id,
            providerPaymentId,
            orderId: order.id,
            alert: 'PAYMENT_REVERSED',
          });
        }
        return 'updated';
      }
      if (payment.status === 'APPROVED') return 'already_approved';
      // Estornada é estado final: um `approved` atrasado não volta a aprovar nem paga o pedido.
      if (payment.status === 'REFUNDED') return 'updated';

      const approvedAt = this.approvedAt(remote);
      // `processed/partially_refunded` exige o valor pago exato, como `accredited` (spec-030). Na
      // prova de produção de 2026-11-08, o estorno parcial deixou `total_paid_amount` no total, e o
      // devolvido só apareceu em `transactions.refunds[]`, que a loja não lê. No cartão (spec-045,
      // decisão 20) o valor pago pode passar do total, porque os juros do parcelamento são do
      // cliente, mas nunca ficar abaixo dele.
      const paidMatches =
        remote.paidAmountCents === null ||
        (card
          ? remote.paidAmountCents >= order.totalCents
          : remote.paidAmountCents === order.totalCents);
      const matches =
        remote.externalReference === (card ? cardReference(payment.id) : order.id) &&
        remote.amountCents === order.totalCents &&
        paidMatches &&
        remote.currency === 'BRL';

      let outcome: SyncOutcome;
      if (!matches) {
        outcome = 'amount_mismatch';
      } else if (order.status === 'PENDING_PAYMENT' && approvedAt <= order.expiresAt) {
        // Pago dentro do prazo: a reserva ainda está de pé, mesmo que o webhook chegue depois.
        const changed = await tx
          .update(orders)
          .set({ status: 'PAID' })
          .where(and(eq(orders.id, order.id), eq(orders.status, 'PENDING_PAYMENT')))
          .returning({ id: orders.id });
        if (changed.length > 0) {
          await applyStockEffect(tx, order.id, sell);
          // Na mesma transação: se ela desfizer, o e-mail não fica pendente (spec-036).
          await this.email.enqueueOrderConfirmation(tx, order.id);
          paidNow = true;
        }
        outcome = 'paid';
      } else if (order.status === 'PAID' || order.status === 'SHIPPED') {
        // Pago por outro caminho (ex.: painel): a cobrança não paga o pedido de novo.
        outcome = 'duplicate_payment';
      } else {
        outcome = 'paid_after_expiry';
      }

      await tx
        .update(payments)
        .set({ status: 'APPROVED', approvedAt, updatedAt: new Date() })
        .where(eq(payments.id, payment.id));
      const alert = alertFor[outcome];
      if (alert) {
        await this.recordAlert(tx, {
          paymentId: payment.id,
          providerPaymentId,
          orderId: order.id,
          alert,
        });
      }
      if (reversed) {
        // Vista pela primeira vez já com estorno parcial (`processed/partially_refunded`).
        await this.recordAlert(tx, {
          paymentId: payment.id,
          providerPaymentId,
          orderId: order.id,
          alert: 'PAYMENT_REVERSED',
        });
      }
      return outcome;
    });
    if (paidNow) this.email.kick();
    return result;
  }

  /**
   * Momento da aprovação: o `last_updated_date` da order na primeira vez que a vemos aprovada
   * (este método só roda na passagem de PENDING para APPROVED). A referência do
   * `GET /v1/orders/{id}` não traz data de aprovação, nem na order nem na transação (spec-021).
   * Sem a data, vale a hora atual, e isso vai para o log: decide se o pagamento entrou no prazo.
   * Vista pela primeira vez já com estorno parcial, a data pode ser a do estorno: pago no prazo e
   * estornado depois do vencimento cai em PAID_AFTER_EXPIRY (limite aceito na spec-028).
   */
  private approvedAt(remote: ProviderPayment): Date {
    if (remote.dateLastUpdated) return remote.dateLastUpdated;
    this.logger.warn(`Pagamento ${remote.id} aprovado sem last_updated_date; usada a hora atual.`);
    return new Date();
  }

  /**
   * Acrescenta o alerta ao histórico, uma vez por tipo (`UNIQUE (payment_id, alert)`), e o deixa em
   * `payments.alert` só se ela ainda estiver vazia. O mesmo update grava `payments.updated_at`
   * (spec-030). Alerta novo vai para o log: ids e tipo, nunca dados do cliente. Repetido, não grava
   * nem registra nada. Também usado pela conciliação, no teto de falhas (RECONCILIATION_STOPPED).
   *
   * Com `reopen`, o alerta repetido que o admin já resolveu volta a abrir, com `created_at` novo,
   * e vai para o log como novo; aberto, segue intacto (spec-018). Só a conciliação reabre: ela
   * só chega ao teto de novo depois de o contador ter sido zerado. `PAYMENT_REVERSED` é regravado
   * em toda sincronização de um `charged_back` ou estorno parcial e reabriria sempre.
   */
  async recordAlert(
    tx: Pick<Database, 'insert' | 'update'>,
    a: { paymentId: string; providerPaymentId: string; orderId: string; alert: PaymentAlert },
    { reopen = false }: { reopen?: boolean } = {},
  ): Promise<void> {
    const insert = tx.insert(paymentAlerts).values({ paymentId: a.paymentId, alert: a.alert });
    const inserted = await (
      reopen
        ? insert.onConflictDoUpdate({
            target: [paymentAlerts.paymentId, paymentAlerts.alert],
            set: { resolvedAt: null, resolvedBy: null, createdAt: sql`now()` },
            setWhere: isNotNull(paymentAlerts.resolvedAt),
          })
        : insert.onConflictDoNothing()
    ).returning({ id: paymentAlerts.id });
    if (inserted.length === 0) return;
    await tx
      .update(payments)
      .set({ alert: sql`COALESCE(${payments.alert}, ${a.alert})`, updatedAt: new Date() })
      .where(eq(payments.id, a.paymentId));
    this.logger.warn(`Pagamento ${a.providerPaymentId} do pedido ${a.orderId}: alerta ${a.alert}.`);
  }

  /** Grava o `x-request-id`. `false` se ele já existia (notificação repetida). */
  private async recordNotification(
    db: Pick<Database, 'insert'>,
    requestId: string,
    providerPaymentId: string,
  ): Promise<boolean> {
    const inserted = await db
      .insert(paymentNotifications)
      .values({ requestId, providerPaymentId })
      .onConflictDoNothing()
      .returning({ id: paymentNotifications.id });
    return inserted.length > 0;
  }
}
