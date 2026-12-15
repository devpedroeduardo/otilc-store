import { createHmac, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp, type CreateAppOptions } from '../src/bootstrap';
import { loadEnv } from '../src/config/env';
import { createDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { seed } from '../src/db/seed';
import {
  PixProviderError,
  type CreateCardInput,
  type CreatedCardPayment,
  type CreatePixInput,
  type CreatedPixPayment,
  type MercadoPagoClient,
  type ProviderPayment,
} from '../src/payments/mercadopago.client';
import { TEST_DATABASE_URL, type TestContext } from './setup';

/** Segredo do webhook gerado a cada execução: nenhum valor real nos testes. */
export const WEBHOOK_SECRET = randomBytes(32).toString('hex');

/**
 * Como `setupTestApp`, mas com o Pix ligado (variáveis fictícias). O cliente do Mercado Pago real
 * é criado, e os testes substituem as duas chamadas com `jest.spyOn`: nada sai para a rede.
 * `extraEnv` acrescenta variáveis, como as do e-mail (spec-036). `options.logStream` captura o log
 * JSON (spec-040).
 */
export async function setupPixTestApp(
  extraEnv: Record<string, string> = {},
  options: CreateAppOptions = {},
): Promise<TestContext> {
  await runMigrations(TEST_DATABASE_URL);
  const { db, pool } = createDatabase(TEST_DATABASE_URL);
  await seed(db);
  const app = await createApp(
    loadEnv({
      NODE_ENV: 'test',
      DATABASE_URL: TEST_DATABASE_URL,
      ORDER_HOLD_MINUTES: '30',
      MP_ACCESS_TOKEN: `TEST-${randomBytes(16).toString('hex')}`,
      MP_WEBHOOK_SECRET: WEBHOOK_SECRET,
      ...extraEnv,
    }),
    options,
  );
  await app.listen(0);
  return { app, db, pool };
}

/** Header `x-signature` como o Mercado Pago monta (ts em segundos). */
export function signature(
  dataId: string,
  requestId: string,
  ts = Math.floor(Date.now() / 1000),
  secret = WEBHOOK_SECRET,
): string {
  const v1 = createHmac('sha256', secret)
    .update(`id:${dataId};request-id:${requestId};ts:${ts};`)
    .digest('hex');
  return `ts=${ts},v1=${v1}`;
}

/** Id de order fictício no formato do Mercado Pago (`ORD` + 26 caracteres). */
export function fakeOrderId(n: number): string {
  return `ORD${String(n).padStart(26, '0')}`;
}

/** Status de order do Mercado Pago (API de Orders) que os testes usam, com o detalhe. */
export const mpStatus = {
  pending: { status: 'action_required', statusDetail: 'waiting_transfer' },
  approved: { status: 'processed', statusDetail: 'accredited' },
  partiallyRefunded: { status: 'processed', statusDetail: 'partially_refunded' },
  canceled: { status: 'canceled', statusDetail: 'canceled' },
  expired: { status: 'failed', statusDetail: 'expired' },
  rejected: { status: 'failed', statusDetail: 'failed' },
  refunded: { status: 'refunded', statusDetail: 'refunded' },
  chargedBack: { status: 'charged_back', statusDetail: 'in_process' },
  // Cartão (spec-045): em análise, desafio 3DS e recusas com detalhe.
  inReview: { status: 'processing', statusDetail: 'in_review' },
  challenge: { status: 'action_required', statusDetail: 'pending_challenge' },
  insufficient: { status: 'failed', statusDetail: 'insufficient_amount' },
  highRisk: { status: 'failed', statusDetail: 'high_risk' },
} as const satisfies Record<string, Pick<ProviderPayment, 'status' | 'statusDetail'>>;

/** Recusa do cancelamento como o cliente real a lança (4xx de order não cancelável). */
export function notCancellable(code: string): PixProviderError {
  return new PixProviderError(`Mercado Pago respondeu 409 (${code}).`, { notCancellable: true });
}

export const QR_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** Como a order do cartão nasce no fake: status, valor pago, últimos dígitos e URL do 3DS. */
export interface CardOutcome {
  status: string;
  statusDetail: string | null;
  /** `null` = não veio; padrão: o total, se aprovada. */
  paidAmountCents?: number | null;
  cardLastFour?: string | null;
  challengeUrl?: string | null;
}

export interface MercadoPagoMock {
  /** Estado das orders "no Mercado Pago", por id. */
  remote: Map<string, ProviderPayment>;
  createSpy: jest.SpyInstance<Promise<CreatedPixPayment>, [CreatePixInput]>;
  /** Resultado da próxima order de cartão criada (padrão: aprovada). Troque entre as chamadas. */
  card: { next: CardOutcome };
  cardSpy: jest.SpyInstance<Promise<CreatedCardPayment>, [CreateCardInput]>;
  getSpy: jest.SpyInstance<Promise<ProviderPayment>, [string]>;
  /** Busca da order pela referência, sobre o mesmo estado de `remote`. */
  findSpy: jest.SpyInstance<Promise<string | null>, [string, Date]>;
  cancelSpy: jest.SpyInstance<Promise<ProviderPayment>, [string]>;
}

/**
 * Substitui as chamadas do cliente do Mercado Pago com `jest.spyOn`, guardando o estado num
 * `Map`. Como a API de Orders: a mesma chave de idempotência devolve a mesma order, id
 * desconhecido é 404, e cancelar uma order que não está mais `action_required` (já cancelada ou
 * já paga) é recusado como não cancelável.
 */
export function mockMercadoPago(client: MercadoPagoClient): MercadoPagoMock {
  const remote = new Map<string, ProviderPayment>();
  const byKey = new Map<string, string>();
  let next = 1_000_000;
  const find = (id: string) => {
    const payment = remote.get(id);
    if (!payment) throw new PixProviderError('Mercado Pago respondeu 404.', { notFound: true });
    return payment;
  };
  const createSpy = jest.spyOn(client, 'createPixPayment').mockImplementation(async (input) => {
    await sleep(10);
    let id = byKey.get(input.idempotencyKey);
    if (!id) {
      id = fakeOrderId(next++);
      byKey.set(input.idempotencyKey, id);
      remote.set(id, {
        id,
        ...mpStatus.pending,
        externalReference: input.orderId,
        amountCents: input.amountCents,
        paidAmountCents: null,
        currency: 'BRL',
        dateLastUpdated: new Date(),
      });
    }
    return { ...remote.get(id)!, qrCode: `00020126-pix-ficticio-${id}`, qrCodeBase64: QR_BASE64 };
  });
  const card: { next: CardOutcome } = { next: { ...mpStatus.approved } };
  const cards = new Map<string, CreatedCardPayment>();
  const cardSpy = jest.spyOn(client, 'createCardPayment').mockImplementation(async (input) => {
    await sleep(10);
    const id = byKey.get(input.idempotencyKey);
    if (id) return { ...cards.get(id)!, ...remote.get(id)! };
    const newId = fakeOrderId(next++);
    byKey.set(input.idempotencyKey, newId);
    const outcome = card.next;
    const approved = outcome.status === 'processed';
    const payment: ProviderPayment = {
      id: newId,
      status: outcome.status,
      statusDetail: outcome.statusDetail,
      externalReference: input.reference,
      amountCents: input.amountCents,
      paidAmountCents:
        outcome.paidAmountCents !== undefined
          ? outcome.paidAmountCents
          : approved
            ? input.amountCents
            : null,
      currency: 'BRL',
      dateLastUpdated: new Date(),
    };
    remote.set(newId, payment);
    const created: CreatedCardPayment = {
      ...payment,
      cardBrand: input.paymentMethodId,
      cardLastFour: outcome.cardLastFour ?? null,
      challengeUrl: outcome.challengeUrl ?? null,
    };
    cards.set(newId, created);
    return { ...created };
  });
  const getSpy = jest.spyOn(client, 'getPayment').mockImplementation(async (id) => {
    await sleep(10);
    return { ...find(id) };
  });
  const findSpy = jest.spyOn(client, 'findOrderId').mockImplementation(async (reference) => {
    await sleep(10);
    return [...remote.values()].find((p) => p.externalReference === reference)?.id ?? null;
  });
  const cancelSpy = jest.spyOn(client, 'cancelPayment').mockImplementation(async (id) => {
    await sleep(10);
    const payment = find(id);
    if (payment.status === 'canceled') throw notCancellable('order_already_canceled');
    if (payment.status !== 'action_required') throw notCancellable('invalid_order_status');
    remote.set(id, { ...payment, ...mpStatus.canceled, dateLastUpdated: new Date() });
    return { ...remote.get(id)! };
  });
  return { remote, createSpy, card, cardSpy, getSpy, findSpy, cancelSpy };
}
