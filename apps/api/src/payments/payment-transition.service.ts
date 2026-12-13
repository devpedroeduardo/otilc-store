import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { DB, type Database } from '../db/client';
import { EmailOutboxService } from '../email/email-outbox.service';
import { orders, paymentAlert, paymentAlerts, paymentNotifications, payments } from '../db/schema';
import { applyStockEffect, stockEffects } from '../orders/order-stock';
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
   */
  async sync(providerPaymentId: string, requestId?: string): Promise<SyncOutcome> {
    const local = await this.findLocal(providerPaymentId);
    if (!local) return 'unknown_payment';
    if (!this.provider) throw new PixProviderError('Pix desligado.');
    const remote = await this.provider.getPayment(providerPaymentId);
    return this.apply(local, remote, requestId);
  }

  /**
   * Como `sync`, mas com o pagamento que o Mercado Pago já devolveu (ex.: resposta do
   * cancelamento), sem consultar de novo. Também roda fora de qualquer transação do chamador.
   */
  async syncFrom(remote: ProviderPayment): Promise<SyncOutcome> {
    const local = await this.findLocal(remote.id);
    if (!local) return 'unknown_payment';
    return this.apply(local, remote);
  }

  private async findLocal(providerPaymentId: string) {
    const local = await this.db.query.payments.findFirst({
      where: eq(payments.providerPaymentId, providerPaymentId),
      columns: { id: true, orderId: true },
    });
    if (!local) {
      // Pagamento que não é da loja, ou notificação que chegou antes de a cobrança ser gravada.
      // Nada é registrado: o reenvio do mesmo `x-request-id` ainda pode ser processado.
      this.logger.warn(`Notificação de pagamento desconhecido ${providerPaymentId}; ignorada.`);
    }
    return local;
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
      if (!unclassified && (payment.checkFailures > 0 || payment.nextCheckAt)) {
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
        remote.externalReference === order.id &&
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
