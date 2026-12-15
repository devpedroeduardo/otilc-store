import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { PaymentMethod } from '@otilc/shared';
import { ENV, type Env } from '../config/env';
import { DB, type Database } from '../db/client';
import { jobFailed, runJob } from '../observability/job-context';
import { payments } from '../db/schema';
import { ORDERLESS_PATTERN, RELEASED_WATCH_HOURS, isOrderlessMarker } from './card-attempt';
import { PIX_PROVIDER, PixProviderError, isOrderId, type PixProvider } from './mercadopago.client';
import { PaymentTransitionService } from './payment-transition.service';
import { skipIfRunning } from './skip-if-running';
import { ON_DEMAND_CHECK_SECONDS } from './pix.service';
import { RECONCILIATION_MAX_FAILURES, reconciliationDelayMs } from './reconciliation-backoff';

/** Máximo de pagamentos conferidos com o Mercado Pago por rodada. */
export const RECONCILIATION_BATCH = 50;

/** Quanto tempo um pagamento com id antigo (não é de order) fica fora da conciliação. */
export const LEGACY_ID_PAUSE_HOURS = 24;

export interface ReconciliationResult {
  /** Pagamentos reivindicados e consultados no Mercado Pago nesta rodada. */
  checked: number;
  /**
   * Consultas ou transições que falharam, ou respostas sem classificação de uma cobrança PENDING
   * (voltam depois do backoff, até o teto).
   */
  failed: number;
}

/** Pagamento reivindicado por uma rodada, com o estado de antes da reivindicação. */
interface ClaimedPayment {
  id: string;
  status: (typeof payments.$inferSelect)['status'];
  orderId: string;
  providerPaymentId: string;
  previous: Date | null;
  claimedAt: Date | null;
  checkFailures: number;
}

/**
 * Resultado do cancelamento do Pix pendente de um pedido:
 * - `no_charge`: o pedido não tem Pix PENDING; nada foi chamado;
 * - `pix_disabled`: tem Pix PENDING, mas o Pix está desligado neste ambiente;
 * - `cancelled`: a cobrança foi encerrada (CANCELLED, ou REJECTED/REFUNDED pela resposta);
 * - `approved`: o Mercado Pago respondeu que o Pix já foi pago; o `syncFrom` aplicou a aprovação;
 * - `failed`: o cancelamento, a consulta ou a transição falhou, ou a cobrança continua PENDING
 *   (vai para o log).
 */
export type CancelChargeResult = 'no_charge' | 'pix_disabled' | 'cancelled' | 'approved' | 'failed';

/** Colunas da cobrança que o cancelamento usa. */
const chargeColumns = {
  id: payments.id,
  orderId: payments.orderId,
  providerPaymentId: payments.providerPaymentId,
};

/**
 * Conciliação periódica do Pix (spec-015): confere com o Mercado Pago os pagamentos que o webhook
 * e a verificação sob demanda podem ter perdido, e cancela no Mercado Pago o Pix de pedido expirado
 * ou que o painel vai marcar como pago ou cancelado (spec-019).
 *
 * Nenhuma chamada ao Mercado Pago acontece com transação ou trava aberta: a reivindicação é um
 * único UPDATE (com `FOR UPDATE SKIP LOCKED` e `last_checked_at = now()`) que termina antes das
 * consultas, e a transição é sempre a do `PaymentTransitionService.sync()`.
 */
@Injectable()
export class PaymentReconciliationService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(PaymentReconciliationService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    @Inject(PIX_PROVIDER) private readonly provider: PixProvider | null,
    @Inject(PaymentTransitionService) private readonly transition: PaymentTransitionService,
  ) {}

  onModuleInit(): void {
    if (this.env.NODE_ENV === 'test' || !this.provider) return;
    // Uma rodada lenta (Mercado Pago devagar) não se sobrepõe à seguinte nesta instância.
    const tick = skipIfRunning(() => this.reconcile(), jobFailed(this.logger));
    this.timer = setInterval(
      () => void runJob('payment-reconciliation', tick),
      this.env.PAYMENT_RECONCILIATION_INTERVAL_MS,
    );
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Uma rodada. Seleciona até 50 pagamentos, os nunca conferidos primeiro:
   * - PENDING criados há mais de 2 min (o webhook chega antes) e há menos de 24 h;
   * - APPROVED nos últimos 7 dias e não conferidos há 6 h (estorno ou contestação);
   * - cartão CANCELLED com consulta marcada, criado há menos de 24 h: a tentativa liberada sem order
   *   ou em análise (spec-045). Vem por último, então nunca tira o lugar das outras no lote;
   * - nunca um conferido há menos de 20 s (verificação sob demanda ou outra instância);
   * - nunca um em backoff (`next_check_at` no futuro) nem um no teto de falhas (spec-020).
   *
   * Pagamento com id antigo (numérico, de antes da API de Orders, spec-021) é pulado: sem chamar
   * o Mercado Pago, sem contar falha e sem RECONCILIATION_STOPPED, só com um log. Ele vem depois
   * dos ids de order no lote e, pulado, fica 24 h fora da seleção (`next_check_at`): ids antigos
   * nunca ocupam o lote no lugar de pagamentos que podem ser conferidos.
   */
  async reconcile(): Promise<ReconciliationResult> {
    if (!this.provider) return { checked: 0, failed: 0 };

    const due = this.db
      .select({ id: payments.id, previous: payments.lastCheckedAt })
      .from(payments)
      .where(
        and(
          or(
            and(
              eq(payments.status, 'PENDING'),
              lt(payments.createdAt, sql`now() - interval '2 minutes'`),
              gt(payments.createdAt, sql`now() - interval '24 hours'`),
            ),
            and(
              eq(payments.status, 'APPROVED'),
              // Redundante (o Pix vale 31 min, então foi criado no máximo 31 min antes de ser
              // aprovado), mas deixa o índice (status, created_at) cortar o histórico antigo.
              gt(payments.createdAt, sql`now() - interval '8 days'`),
              gt(payments.approvedAt, sql`now() - interval '7 days'`),
              or(
                isNull(payments.lastCheckedAt),
                lt(payments.lastCheckedAt, sql`now() - interval '6 hours'`),
              ),
            ),
            and(
              eq(payments.status, 'CANCELLED'),
              eq(payments.method, 'credit_card'),
              isNotNull(payments.nextCheckAt),
              gt(payments.createdAt, sql`now() - make_interval(hours => ${RELEASED_WATCH_HOURS})`),
            ),
          ),
          or(
            isNull(payments.lastCheckedAt),
            lt(
              payments.lastCheckedAt,
              sql`now() - make_interval(secs => ${ON_DEMAND_CHECK_SECONDS})`,
            ),
          ),
          lt(payments.checkFailures, RECONCILIATION_MAX_FAILURES),
          or(isNull(payments.nextCheckAt), lte(payments.nextCheckAt, sql`now()`)),
        ),
      )
      .orderBy(
        sql`CASE WHEN ${payments.status} = 'CANCELLED' THEN 2
          WHEN ${payments.providerPaymentId} LIKE 'ORD%' THEN 0
          WHEN ${payments.providerPaymentId} LIKE ${ORDERLESS_PATTERN} THEN 0
          ELSE 1 END`,
        sql`${payments.lastCheckedAt} ASC NULLS FIRST`,
      )
      .limit(RECONCILIATION_BATCH)
      .for('update', { skipLocked: true })
      .as('due');

    // Reivindicação num comando só: o UPDATE termina (e solta as travas) antes das consultas.
    // Outra instância pula as linhas travadas e, depois do commit, as descarta pelo filtro de 20 s.
    // `next_check_at = now()` marca a consulta em andamento: qualquer resposta do Mercado Pago
    // aplicada pela transição (ex.: webhook no meio) a apaga, e a falha desta rodada não conta.
    const claimed = await this.db
      .update(payments)
      .set({ lastCheckedAt: sql`now()`, nextCheckAt: sql`now()` })
      .from(due)
      .where(eq(payments.id, due.id))
      .returning({
        id: payments.id,
        status: payments.status,
        orderId: payments.orderId,
        providerPaymentId: payments.providerPaymentId,
        previous: due.previous,
        claimedAt: payments.lastCheckedAt,
        checkFailures: payments.checkFailures,
      });

    let failed = 0;
    const skipped: string[] = [];
    for (const payment of claimed) {
      if (!isOrderId(payment.providerPaymentId) && !isOrderlessMarker(payment.providerPaymentId)) {
        skipped.push(payment.id);
        this.logger.warn(
          `Conciliação do pagamento ${payment.id} pulada por ${LEGACY_ID_PAUSE_HOURS} h: id do provedor não é de order.`,
        );
        continue;
      }
      let failure: string | null = null;
      try {
        // Sucesso zera o backoff dentro da transição (vale também para o webhook).
        const outcome = await this.transition.sync(payment.providerPaymentId);
        if (outcome === 'pending_unclassified') failure = 'resposta sem classificação';
      } catch (err) {
        failure = (err as Error).message;
      }
      if (failure !== null) failed++;
      if (payment.status === 'CANCELLED') await this.watchAgain(payment, failure);
      else if (failure !== null) await this.recordFailure(payment, failure);
    }
    if (skipped.length > 0) {
      await this.db
        .update(payments)
        .set({ nextCheckAt: sql`now() + make_interval(hours => ${LEGACY_ID_PAUSE_HOURS})` })
        .where(inArray(payments.id, skipped));
    }
    const checked = claimed.length - skipped.length;
    if (checked > 0) {
      this.logger.log(`Conciliação: ${checked} pagamento(s) conferido(s), ${failed} com falha.`);
    }
    return { checked, failed };
  }

  /**
   * Remarca a consulta de um cartão liberado que a rodada não resolveu: a order não apareceu, a
   * busca falhou ou ela segue em análise. Usa o contador e o backoff da conciliação, mas para uma
   * falha antes do teto: não achar a order é o esperado aqui, então não há alerta, e quem encerra a
   * espera é a janela de `RELEASED_WATCH_HOURS`. A consulta que resolveu apagou `next_check_at` ou
   * tirou a cobrança de CANCELLED, e aí nada muda.
   */
  private async watchAgain(payment: ClaimedPayment, failure: string | null): Promise<void> {
    const checks = Math.min(payment.checkFailures + 1, RECONCILIATION_MAX_FAILURES - 1);
    const delaySeconds =
      reconciliationDelayMs(checks, this.env.PAYMENT_RECONCILIATION_INTERVAL_MS) / 1000;
    if (failure !== null) {
      this.logger.warn(`Busca da cobrança liberada ${payment.id} falhou: ${failure}`);
    }
    try {
      await this.db
        .update(payments)
        .set({
          checkFailures: checks,
          nextCheckAt: sql`now() + make_interval(secs => ${delaySeconds})`,
        })
        .where(
          and(
            eq(payments.id, payment.id),
            eq(payments.status, 'CANCELLED'),
            isNotNull(payments.nextCheckAt),
          ),
        );
    } catch (err) {
      this.logger.error(err);
    }
  }

  /**
   * Conta a falha num UPDATE só (spec-020): `check_failures + 1`, a próxima consulta com backoff
   * e o `last_checked_at` de antes da reivindicação (um APPROVED não espera 6 h, só o backoff).
   * Na 8ª falha seguida, sem próxima consulta, grava RECONCILIATION_STOPPED na mesma transação.
   * Falha é erro do Mercado Pago ou resposta sem classificação de uma cobrança PENDING (spec-028).
   *
   * Só se ninguém conferiu o pagamento depois da reivindicação (o banco guarda microssegundos e o
   * `Date` só milissegundos, por isso o limite é `claimedAt + 1 ms`), se o contador não mudou e se
   * a marca da reivindicação (`next_check_at`) continua lá: uma resposta do Mercado Pago aplicada
   * no meio (webhook) a apaga, mesmo com o contador já zerado. Nesses casos nada é gravado.
   */
  private async recordFailure(payment: ClaimedPayment, message: string): Promise<void> {
    const { id, orderId, providerPaymentId, previous, claimedAt, checkFailures } = payment;
    if (!claimedAt) return;
    const failures = checkFailures + 1;
    const stopped = failures >= RECONCILIATION_MAX_FAILURES;
    const delaySeconds =
      reconciliationDelayMs(failures, this.env.PAYMENT_RECONCILIATION_INTERVAL_MS) / 1000;
    try {
      const updated = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .update(payments)
          .set({
            lastCheckedAt: previous,
            checkFailures: failures,
            nextCheckAt: stopped ? null : sql`now() + make_interval(secs => ${delaySeconds})`,
          })
          .where(
            and(
              eq(payments.id, id),
              eq(payments.checkFailures, checkFailures),
              isNotNull(payments.nextCheckAt),
              lt(payments.lastCheckedAt, new Date(claimedAt.getTime() + 1)),
            ),
          )
          .returning({ nextCheckAt: payments.nextCheckAt });
        if (row && stopped) {
          // Parou de novo depois de retomada: o alerta já resolvido volta a abrir (spec-018).
          await this.transition.recordAlert(
            tx,
            {
              paymentId: id,
              providerPaymentId,
              orderId,
              alert: 'RECONCILIATION_STOPPED',
            },
            { reopen: true },
          );
        }
        return row;
      });

      if (!updated) {
        this.logger.warn(`Conciliação do pagamento ${providerPaymentId} falhou: ${message}`);
      } else if (stopped) {
        this.logger.warn(
          `Conciliação do pagamento ${providerPaymentId} falhou (${failures}/${RECONCILIATION_MAX_FAILURES}): ${message}`,
        );
        this.logger.error(
          `Conciliação do pagamento ${providerPaymentId} (pedido ${orderId}) parou depois de ${failures} falhas seguidas; alerta RECONCILIATION_STOPPED.`,
        );
      } else {
        this.logger.warn(
          `Conciliação do pagamento ${providerPaymentId} falhou (${failures}/${RECONCILIATION_MAX_FAILURES}), próxima consulta em ${updated.nextCheckAt?.toISOString()}: ${message}`,
        );
      }
    } catch (err) {
      this.logger.warn(`Conciliação do pagamento ${providerPaymentId} falhou: ${message}`);
      this.logger.error(err);
    }
  }

  /**
   * Cancela no Mercado Pago o Pix pendente dos pedidos que acabaram de expirar. Chamado depois do
   * commit da expiração. Falha só vai para o log: a conciliação confere o pagamento depois.
   * Se o Mercado Pago responder que o Pix já foi pago, o `sync` aplica PAID_AFTER_EXPIRY.
   */
  async cancelForExpiredOrders(orderIds: string[]): Promise<void> {
    if (!this.provider || orderIds.length === 0) return;
    const pending = await this.db
      .select(chargeColumns)
      .from(payments)
      .where(and(inArray(payments.orderId, orderIds), eq(payments.status, 'PENDING')));

    for (const charge of pending) await this.cancelCharge(this.provider, charge);
  }

  /**
   * Cancela no Mercado Pago a cobrança pendente de um pedido, antes de o painel marcá-lo como pago
   * ou cancelado (spec-019). Com `method`, cancela só a cobrança desse meio: o cartão cancela o Pix
   * antes de cobrar, sob a trava do pedido (spec-045). Usa as próprias transações, nunca a de quem
   * chama; quem chama decide o que fazer com o resultado. Sem `provider` e com Pix pendente no
   * banco, devolve `pix_disabled` (o painel recusa).
   */
  async cancelPendingCharge(orderId: string, method?: PaymentMethod): Promise<CancelChargeResult> {
    const [charge] = await this.db
      .select(chargeColumns)
      .from(payments)
      .where(
        and(
          eq(payments.orderId, orderId),
          eq(payments.status, 'PENDING'),
          method ? eq(payments.method, method) : undefined,
        ),
      );
    if (!charge) return 'no_charge';
    if (!this.provider) return 'pix_disabled';
    return this.cancelCharge(this.provider, charge);
  }

  /**
   * Cancelamento da order e transição pela resposta (`syncFrom`). Se o Mercado Pago recusa porque
   * a order não é mais cancelável (já cancelada ou já paga), consulta a order e aplica o estado
   * real: aprovada vira `approved`, como na spec-019. O resultado vem do status local depois da
   * transição: só uma cobrança encerrada garante que o QR não é mais pagável.
   * Falha vai para o log com os ids do pagamento e do pedido, nunca com dados do cliente.
   */
  private async cancelCharge(
    provider: PixProvider,
    charge: { id: string; orderId: string; providerPaymentId: string },
  ): Promise<CancelChargeResult> {
    const { orderId } = charge;
    let { providerPaymentId } = charge;
    try {
      if (isOrderlessMarker(providerPaymentId)) {
        // Cartão ainda sem order (spec-045): a busca a recupera ou, passado o prazo, libera o
        // pedido. Só uma order achada e ainda pendente segue para o cancelamento.
        await this.transition.sync(providerPaymentId);
        const found = await this.db.query.payments.findFirst({
          where: eq(payments.id, charge.id),
          columns: { status: true, providerPaymentId: true },
        });
        if (!found || found.status !== 'PENDING' || isOrderlessMarker(found.providerPaymentId)) {
          return this.cancelResult(charge, providerPaymentId);
        }
        providerPaymentId = found.providerPaymentId;
      }
      const remote = await provider.cancelPayment(providerPaymentId).catch((err: unknown) => {
        if (err instanceof PixProviderError && err.notCancellable) {
          return provider.getPayment(providerPaymentId);
        }
        throw err;
      });
      await this.transition.syncFrom(remote);
    } catch (err) {
      this.logger.warn(
        `Cancelamento do Pix ${providerPaymentId} falhou (pedido ${orderId}): ${(err as Error).message}`,
      );
      return 'failed';
    }
    return this.cancelResult(charge, providerPaymentId);
  }

  private async cancelResult(
    charge: { id: string; orderId: string },
    providerPaymentId: string,
  ): Promise<CancelChargeResult> {
    const after = await this.db.query.payments.findFirst({
      where: eq(payments.id, charge.id),
      columns: { status: true },
    });
    if (after?.status === 'APPROVED') return 'approved';
    if (!after || after.status === 'PENDING') {
      // Resposta que não encerra a cobrança (ex.: status desconhecido): o QR pode continuar vivo.
      this.logger.warn(
        `Cancelamento do Pix ${providerPaymentId} falhou (pedido ${charge.orderId}): a cobrança continua pendente.`,
      );
      return 'failed';
    }
    return 'cancelled';
  }
}
