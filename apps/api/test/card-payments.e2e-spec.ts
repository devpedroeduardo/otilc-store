import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { paymentChargeSchema, paymentOptionsSchema } from '@otilc/shared';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { emailOutbox, orders, paymentAlerts, payments, products, variants } from '../src/db/schema';
import { OrdersService } from '../src/orders/orders.service';
import {
  PIX_PROVIDER,
  PixProviderError,
  type MercadoPagoClient,
} from '../src/payments/mercadopago.client';
import { PaymentReconciliationService } from '../src/payments/payment-reconciliation.service';
import { captureLogs } from './log-capture';
import {
  mockMercadoPago,
  mpStatus,
  setupPixTestApp,
  signature,
  type MercadoPagoMock,
} from './pix-setup';
import { resetData, setupTestApp, teardownTestApp, type TestContext } from './setup';
import { withShipping } from './shipping-setup';

const MISSING_ID = '00000000-0000-4000-8000-000000000000';
const customer = { name: 'Ana Souza', email: 'ana@example.com', phone: '+5585999990000' };
// CPF fictício do sandbox do Mercado Pago; o token é gerado a cada pedido de cobrança.
const CPF = '12345678909';
const ACCESS_TOKEN = `TEST-${randomBytes(16).toString('hex')}`;
const CHALLENGE_URL = 'https://www.mercadopago.com.br/auth/card/validation/pages/remedies/ficticio';

function cardBody(overrides: Record<string, unknown> = {}) {
  return {
    token: randomBytes(16).toString('hex'),
    paymentMethodId: 'master',
    paymentTypeId: 'credit_card',
    installments: 3,
    payer: { identification: { type: 'CPF', number: CPF } },
    lastFourDigits: '6351',
    deviceId: 'armor.teste-device-ficticio',
    ...overrides,
  };
}

describe('Cartão de crédito com Mercado Pago (integração com Postgres, provedor simulado)', () => {
  let ctx: TestContext;
  let client: MercadoPagoClient;
  let mp: MercadoPagoMock;
  const logs = captureLogs();
  let ipCounter = 0;
  const nextIp = () => `10.61.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

  beforeAll(async () => {
    // Teto de 6 parcelas, para testar o limite da loja abaixo do absoluto (12).
    ctx = await setupPixTestApp(
      { MP_MAX_INSTALLMENTS: '6', MP_ACCESS_TOKEN: ACCESS_TOKEN },
      { logStream: logs.stream },
    );
    client = ctx.app.get<MercadoPagoClient>(PIX_PROVIDER);
  });
  beforeEach(async () => {
    await resetData(ctx.db);
    await ctx.db.execute(sql`TRUNCATE payment_notifications`);
    mp = mockMercadoPago(client);
    logs.clear();
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => teardownTestApp(ctx));

  const http = () => request(ctx.app.getHttpServer());
  const payCard = (orderId: string, body: object = cardBody()) =>
    http().post(`/api/orders/${orderId}/card`).set('X-Forwarded-For', nextIp()).send(body);
  const createPix = (orderId: string) =>
    http().post(`/api/orders/${orderId}/pix`).set('X-Forwarded-For', nextIp());
  const get = (path: string) => http().get(path).set('X-Forwarded-For', nextIp());

  function webhook(dataId: string, requestId = randomUUID()) {
    return http()
      .post(`/api/webhooks/mercadopago?data.id=${dataId}&type=order`)
      .set('X-Forwarded-For', nextIp())
      .set('x-request-id', requestId)
      .set('x-signature', signature(dataId, requestId))
      .send({ type: 'order', action: 'order.processed', data: { id: dataId } });
  }

  async function variantWithStock(slug: string, stock: number) {
    const product = await ctx.db.query.products.findFirst({
      where: eq(products.slug, slug),
      with: { variants: true },
    });
    if (!product) throw new Error(`produto ${slug} ausente na seed`);
    const [v] = product.variants;
    await ctx.db.update(variants).set({ stock }).where(eq(variants.id, v.id));
    return v;
  }

  async function placeOrder(quantity = 1, stock = 5) {
    const v = await variantWithStock('05-camiseta-preta', stock);
    const res = await http()
      .post('/api/orders')
      .set('X-Forwarded-For', nextIp())
      .send(await withShipping(ctx.db, { items: [{ variantId: v.id, quantity }], customer }))
      .expect(201);
    return { ...(res.body as { id: string; totalCents: number }), variantId: v.id };
  }

  const stockOf = async (variantId: string) => {
    const [v] = await ctx.db
      .select({ stock: variants.stock, reserved: variants.reserved })
      .from(variants)
      .where(eq(variants.id, variantId));
    return v;
  };
  const orderStatus = async (id: string) =>
    (await ctx.db.query.orders.findFirst({ where: eq(orders.id, id) }))?.status;
  const chargesOf = (orderId: string) =>
    ctx.db.query.payments.findMany({
      where: eq(payments.orderId, orderId),
      orderBy: (p, { asc }) => [asc(p.createdAt)],
    });
  const alertsOf = async (paymentId: string) =>
    (await ctx.db.select().from(paymentAlerts).where(eq(paymentAlerts.paymentId, paymentId))).map(
      (a) => a.alert,
    );
  const approveRemote = (id: string, extra: { paidAmountCents?: number } = {}) => {
    const current = mp.remote.get(id)!;
    mp.remote.set(id, {
      ...current,
      ...mpStatus.approved,
      paidAmountCents: extra.paidAmountCents ?? current.amountCents,
      dateLastUpdated: new Date(),
    });
  };

  describe('POST /api/orders/:id/card', () => {
    it('aprovado na hora: PAID, estoque baixa, e-mail na fila; o webhook depois não muda nada', async () => {
      const order = await placeOrder(2);
      expect(await stockOf(order.variantId)).toEqual({ stock: 5, reserved: 2 });

      const res = await payCard(order.id).expect(201);

      expect(paymentChargeSchema.parse(res.body)).toEqual({
        method: 'credit_card',
        orderId: order.id,
        orderStatus: 'PAID',
        status: 'APPROVED',
        amountCents: order.totalCents,
        installments: 3,
        cardBrand: 'master',
        cardLastFour: '6351',
        declineCode: null,
        challengeUrl: null,
        expiresAt: expect.any(String),
      });
      expect(await orderStatus(order.id)).toBe('PAID');
      expect(await stockOf(order.variantId)).toEqual({ stock: 3, reserved: 0 });
      const outbox = await ctx.db
        .select()
        .from(emailOutbox)
        .where(eq(emailOutbox.orderId, order.id));
      expect(outbox).toHaveLength(1);

      const [charge] = await chargesOf(order.id);
      expect(charge).toMatchObject({
        method: 'credit_card',
        status: 'APPROVED',
        installments: 3,
        cardBrand: 'master',
        cardLastFour: '6351',
        qrCode: null,
        declineCode: null,
      });

      // Webhook da mesma order, duas vezes: nada muda (nem estoque, nem e-mail).
      await webhook(charge.providerPaymentId).expect(200);
      const requestId = randomUUID();
      await webhook(charge.providerPaymentId, requestId).expect(200);
      await webhook(charge.providerPaymentId, requestId).expect(200);
      expect(await stockOf(order.variantId)).toEqual({ stock: 3, reserved: 0 });
      expect(
        await ctx.db.select().from(emailOutbox).where(eq(emailOutbox.orderId, order.id)),
      ).toHaveLength(1);
      expect(await alertsOf(charge.id)).toEqual([]);
    });

    it('cobra o total do pedido (com frete) e o e-mail do pedido; repassa parcelas, token, documento e device ID', async () => {
      const order = await placeOrder();
      const body = cardBody({ installments: 6 });

      await payCard(order.id, body).expect(201);

      expect(mp.cardSpy).toHaveBeenCalledTimes(1);
      const [input] = mp.cardSpy.mock.calls[0];
      const [charge] = await chargesOf(order.id);
      expect(input).toEqual({
        reference: `card-${charge.id}`,
        orderNumber: expect.any(Number),
        amountCents: order.totalCents,
        payerEmail: customer.email,
        token: body.token,
        paymentMethodId: 'master',
        installments: 6,
        identification: { type: 'CPF', number: CPF },
        deviceId: 'armor.teste-device-ficticio',
        idempotencyKey: `otilc-card-${charge.id}`,
      });
      const [row] = await ctx.db
        .select({ totalCents: orders.totalCents, shippingCents: orders.shippingCents })
        .from(orders)
        .where(eq(orders.id, order.id));
      expect(input.amountCents).toBe(row.totalCents);
      expect((await chargesOf(order.id))[0]).toMatchObject({
        installments: 6,
        amountCents: row.totalCents,
      });
    });

    it('valor, e-mail ou status no corpo são recusados com 400, sem chamar o Mercado Pago', async () => {
      const order = await placeOrder();
      for (const extra of [
        { amount: 1 },
        { amountCents: 1 },
        { email: 'outra@example.com' },
        { status: 'APPROVED' },
        { issuerId: '24' },
      ]) {
        await payCard(order.id, cardBody(extra)).expect(400);
      }
      await payCard(order.id, cardBody({ paymentTypeId: 'debit_card' })).expect(400);
      expect(mp.cardSpy).not.toHaveBeenCalled();
      expect(await chargesOf(order.id)).toEqual([]);
    });

    it('parcelas acima de MP_MAX_INSTALLMENTS → 400 INSTALLMENTS_NOT_ALLOWED; menos de 1 ou mais de 12 → 400', async () => {
      const order = await placeOrder();
      const res = await payCard(order.id, cardBody({ installments: 7 })).expect(400);
      expect(res.body).toMatchObject({ code: 'INSTALLMENTS_NOT_ALLOWED' });
      await payCard(order.id, cardBody({ installments: 0 })).expect(400);
      await payCard(order.id, cardBody({ installments: 13 })).expect(400);
      expect(mp.cardSpy).not.toHaveBeenCalled();
    });

    it('404 pedido inexistente; 400 id malformado; 409 pedido que não pode ser pago', async () => {
      await payCard(MISSING_ID).expect(404);
      await payCard('123').expect(400);
      const order = await placeOrder();
      await ctx.db
        .update(orders)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(orders.id, order.id));
      const res = await payCard(order.id).expect(409);
      expect(res.body).toMatchObject({ code: 'ORDER_NOT_PAYABLE' });
      expect(mp.cardSpy).not.toHaveBeenCalled();
    });

    it('recusado: REJECTED com o código do contrato; nova tentativa permitida e aprovada', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.insufficient };

      const rejected = await payCard(order.id).expect(201);

      expect(rejected.body).toMatchObject({
        status: 'REJECTED',
        declineCode: 'INSUFFICIENT_FUNDS',
        orderStatus: 'PENDING_PAYMENT',
      });
      expect(JSON.stringify(rejected.body)).not.toContain('insufficient_amount');
      expect((await chargesOf(order.id))[0]).toMatchObject({
        status: 'REJECTED',
        declineCode: 'INSUFFICIENT_FUNDS',
      });

      mp.card.next = { ...mpStatus.approved };
      const approved = await payCard(order.id).expect(201);
      expect(approved.body).toMatchObject({ status: 'APPROVED', orderStatus: 'PAID' });
      expect(mp.cardSpy.mock.calls.map(([i]) => i.idempotencyKey)).toEqual(
        (await chargesOf(order.id)).map((c) => `otilc-card-${c.id}`),
      );
    });

    it('detalhe de recusa fora da tabela vira TRY_OTHER_CARD', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.highRisk };
      const res = await payCard(order.id).expect(201);
      expect(res.body).toMatchObject({ status: 'REJECTED', declineCode: 'TRY_OTHER_CARD' });
    });

    it('5 tentativas recusadas; a sexta → 409 CARD_ATTEMPTS_EXCEEDED e o Pix continua disponível', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.insufficient };
      for (let i = 0; i < 5; i++) await payCard(order.id).expect(201);

      const res = await payCard(order.id).expect(409);

      expect(res.body).toMatchObject({ code: 'CARD_ATTEMPTS_EXCEEDED' });
      expect(mp.cardSpy).toHaveBeenCalledTimes(5);
      const options = await get(`/api/orders/${order.id}/payment-options`).expect(200);
      expect(options.body.card).toMatchObject({ attemptsLeft: 0 });
      await createPix(order.id).expect(201);

      // Sem tentativas, o cartão recusa antes de cancelar o Pix pendente.
      await payCard(order.id).expect(409, /CARD_ATTEMPTS_EXCEEDED/);
      expect(mp.cancelSpy).not.toHaveBeenCalled();
      expect(mp.cardSpy).toHaveBeenCalledTimes(5);
      const pix = await chargesOf(order.id);
      expect(pix.filter((c) => c.method === 'pix')).toMatchObject([{ status: 'PENDING' }]);
    });

    it('limita a 10 cobranças no cartão por minuto por IP (429)', async () => {
      const ip = '10.69.0.1';
      const send = () =>
        http().post(`/api/orders/${randomUUID()}/card`).set('X-Forwarded-For', ip).send(cardBody());
      for (let i = 0; i < 10; i++) await send().expect(404);
      await send().expect(429);
      expect(mp.cardSpy).not.toHaveBeenCalled();
    });

    it('tentativas simultâneas nunca passam de 5', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.insufficient };

      const results = await Promise.all(Array.from({ length: 9 }, () => payCard(order.id)));

      // Quem chega com outra tentativa gravada e ainda sem resultado recebe PAYMENT_IN_PROGRESS;
      // depois da quinta, CARD_ATTEMPTS_EXCEEDED. Nunca mais de 5 cobranças nem de 5 chamadas.
      const created = results.filter((r) => r.status === 201);
      expect(created.length).toBeGreaterThanOrEqual(1);
      expect(created.length).toBeLessThanOrEqual(5);
      for (const r of results.filter((x) => x.status !== 201)) {
        expect(r.status).toBe(409);
        expect(['CARD_ATTEMPTS_EXCEEDED', 'PAYMENT_IN_PROGRESS']).toContain(r.body.code);
      }
      expect(await chargesOf(order.id)).toHaveLength(created.length);

      // Em sequência, as tentativas que sobraram passam, e a seguinte esbarra no limite.
      for (let i = created.length; i < 5; i++) await payCard(order.id).expect(201);
      await payCard(order.id).expect(409, /CARD_ATTEMPTS_EXCEEDED/);
      expect(await chargesOf(order.id)).toHaveLength(5);
      expect(mp.cardSpy).toHaveBeenCalledTimes(5);
    });

    it('recusa sem order (400) → 503 CARD_UNAVAILABLE, a tentativa não conta e o pedido segue livre', async () => {
      const order = await placeOrder();
      mp.cardSpy.mockRejectedValueOnce(
        new PixProviderError('Mercado Pago respondeu 400.', { noOrder: true }),
      );

      const res = await payCard(order.id).expect(503);

      expect(res.body).toMatchObject({ code: 'CARD_UNAVAILABLE' });
      const [refused] = await chargesOf(order.id);
      expect(refused).toMatchObject({ status: 'CANCELLED', nextCheckAt: null });
      const options = await get(`/api/orders/${order.id}/payment-options`).expect(200);
      expect(options.body.card).toMatchObject({ attemptsLeft: 5 });

      await payCard(order.id).expect(201);
      // Token novo, corpo novo: cada tentativa tem a própria chave.
      const keys = mp.cardSpy.mock.calls.map(([i]) => i.idempotencyKey);
      expect(new Set(keys).size).toBe(2);
      expect(await orderStatus(order.id)).toBe('PAID');
    });
  });

  describe('em análise e 3DS', () => {
    it('processing/in_review fica PENDING e bloqueia nova cobrança; o webhook aprova depois', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.inReview };

      const res = await payCard(order.id).expect(201);
      expect(res.body).toMatchObject({ status: 'PENDING', orderStatus: 'PENDING_PAYMENT' });

      const again = await payCard(order.id).expect(409);
      expect(again.body).toMatchObject({ code: 'PAYMENT_IN_PROGRESS' });
      const pix = await createPix(order.id).expect(409);
      expect(pix.body).toMatchObject({ code: 'PAYMENT_IN_PROGRESS' });
      expect(mp.createSpy).not.toHaveBeenCalled();

      const [charge] = await chargesOf(order.id);
      approveRemote(charge.providerPaymentId);
      await webhook(charge.providerPaymentId).expect(200);

      expect(await orderStatus(order.id)).toBe('PAID');
      expect((await chargesOf(order.id))[0].status).toBe('APPROVED');
    });

    it('em análise e recusado depois pela conciliação: REJECTED com código, nova tentativa liberada', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.inReview };
      await payCard(order.id).expect(201);
      const [charge] = await chargesOf(order.id);
      await ctx.db
        .update(payments)
        .set({ createdAt: new Date(Date.now() - 3 * 60_000) })
        .where(eq(payments.id, charge.id));
      mp.remote.set(charge.providerPaymentId, {
        ...mp.remote.get(charge.providerPaymentId)!,
        status: 'failed',
        statusDetail: 'rejected_by_issuer',
      });

      const result = await ctx.app.get(PaymentReconciliationService).reconcile();

      expect(result).toEqual({ checked: 1, failed: 0 });
      expect((await chargesOf(order.id))[0]).toMatchObject({
        status: 'REJECTED',
        declineCode: 'REJECTED_BY_BANK',
      });
      const latest = await get(`/api/orders/${order.id}/payment`).expect(200);
      expect(latest.body).toMatchObject({
        method: 'credit_card',
        status: 'REJECTED',
        declineCode: 'REJECTED_BY_BANK',
      });
      mp.card.next = { ...mpStatus.approved };
      await payCard(order.id).expect(201);
      expect(await orderStatus(order.id)).toBe('PAID');
    });

    it('action_required/pending_challenge fica PENDING; a URL do desafio só sai na resposta do POST', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.challenge, challengeUrl: CHALLENGE_URL };

      const res = await payCard(order.id).expect(201);

      expect(res.body).toMatchObject({ status: 'PENDING', challengeUrl: CHALLENGE_URL });
      const latest = await get(`/api/orders/${order.id}/payment`).expect(200);
      expect(latest.body).toMatchObject({ status: 'PENDING', challengeUrl: null });
    });
  });

  describe('Pix pendente e cartão', () => {
    it('o Pix PENDING é cancelado no Mercado Pago antes da cobrança no cartão', async () => {
      const order = await placeOrder();
      await createPix(order.id).expect(201);

      await payCard(order.id).expect(201);

      expect(mp.cancelSpy).toHaveBeenCalledTimes(1);
      expect(mp.cancelSpy.mock.invocationCallOrder[0]).toBeLessThan(
        mp.cardSpy.mock.invocationCallOrder[0],
      );
      const [pix, card] = await chargesOf(order.id);
      expect(pix).toMatchObject({ method: 'pix', status: 'CANCELLED' });
      expect(card).toMatchObject({ method: 'credit_card', status: 'APPROVED' });
      expect(await orderStatus(order.id)).toBe('PAID');
    });

    it('cancelamento do Pix falha → 503 CARD_UNAVAILABLE, sem cobrar o cartão; o Pix segue', async () => {
      const order = await placeOrder();
      await createPix(order.id).expect(201);
      mp.cancelSpy.mockRejectedValueOnce(new PixProviderError('Mercado Pago indisponível (rede).'));

      const res = await payCard(order.id).expect(503);

      expect(res.body).toMatchObject({ code: 'CARD_UNAVAILABLE' });
      expect(mp.cardSpy).not.toHaveBeenCalled();
      expect((await chargesOf(order.id)).map((c) => c.status)).toEqual(['PENDING']);
    });

    it('Pix já pago ao cancelar → o pedido fica PAID pelo Pix e o cartão responde 409', async () => {
      const order = await placeOrder();
      await createPix(order.id).expect(201);
      const [pix] = await chargesOf(order.id);
      approveRemote(pix.providerPaymentId);

      const res = await payCard(order.id).expect(409);

      expect(res.body).toMatchObject({ code: 'ORDER_NOT_PAYABLE' });
      expect(mp.cardSpy).not.toHaveBeenCalled();
      expect(await orderStatus(order.id)).toBe('PAID');
    });

    it('4 tentativas + Pix PENDING + 2 cartões simultâneos: uma cobrança, um 409 e o Pix cancelado só por quem cobrou', async () => {
      mp.card.next = { ...mpStatus.insufficient };
      for (let round = 0; round < 3; round++) {
        const order = await placeOrder();
        for (let i = 0; i < 4; i++) await payCard(order.id).expect(201);
        await createPix(order.id).expect(201);
        mp.cancelSpy.mockClear();
        mp.cardSpy.mockClear();

        const results = await Promise.all([payCard(order.id), payCard(order.id)]);

        expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
        expect(results.find((r) => r.status === 409)?.body).toMatchObject({
          code: 'CARD_ATTEMPTS_EXCEEDED',
        });
        expect(mp.cardSpy).toHaveBeenCalledTimes(1);
        expect(mp.cancelSpy).toHaveBeenCalledTimes(1);
        expect(mp.cancelSpy.mock.invocationCallOrder[0]).toBeLessThan(
          mp.cardSpy.mock.invocationCallOrder[0],
        );
        const charges = await chargesOf(order.id);
        expect(charges.filter((c) => c.method === 'credit_card')).toHaveLength(5);
        expect(charges.filter((c) => c.method === 'pix')).toMatchObject([{ status: 'CANCELLED' }]);
      }
    });

    it('Pix e cartão simultâneos no mesmo pedido: no máximo uma cobrança PENDING', async () => {
      for (let round = 0; round < 3; round++) {
        const order = await placeOrder();
        mp.card.next = { ...mpStatus.inReview };

        await Promise.all([
          createPix(order.id),
          payCard(order.id),
          createPix(order.id),
          payCard(order.id),
        ]);

        const pending = (await chargesOf(order.id)).filter((c) => c.status === 'PENDING');
        expect(pending.length).toBeLessThanOrEqual(1);
      }
    });
  });

  describe('prazo, estorno e contestação', () => {
    it('cartão aprovado depois da expiração → PAID_AFTER_EXPIRY, pedido não pago, estoque devolvido', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.inReview };
      await payCard(order.id).expect(201);
      const [charge] = await chargesOf(order.id);

      await ctx.db
        .update(orders)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(orders.id, order.id));
      await ctx.app.get(OrdersService).expireDue();
      approveRemote(charge.providerPaymentId);
      await webhook(charge.providerPaymentId).expect(200);

      expect(await orderStatus(order.id)).toBe('EXPIRED');
      expect(await stockOf(order.variantId)).toEqual({ stock: 5, reserved: 0 });
      expect((await chargesOf(order.id))[0].status).toBe('APPROVED');
      expect(await alertsOf(charge.id)).toEqual(['PAID_AFTER_EXPIRY']);
    });

    it('estorno (refunded) → REFUNDED + PAYMENT_REVERSED; pedido e estoque intactos', async () => {
      const order = await placeOrder();
      await payCard(order.id).expect(201);
      const [charge] = await chargesOf(order.id);
      mp.remote.set(charge.providerPaymentId, {
        ...mp.remote.get(charge.providerPaymentId)!,
        ...mpStatus.refunded,
      });

      await webhook(charge.providerPaymentId).expect(200);

      expect((await chargesOf(order.id))[0].status).toBe('REFUNDED');
      expect(await alertsOf(charge.id)).toEqual(['PAYMENT_REVERSED']);
      expect(await orderStatus(order.id)).toBe('PAID');
      expect(await stockOf(order.variantId)).toEqual({ stock: 4, reserved: 0 });
    });

    it('contestação (charged_back) → APPROVED + PAYMENT_REVERSED; pedido intacto', async () => {
      const order = await placeOrder();
      await payCard(order.id).expect(201);
      const [charge] = await chargesOf(order.id);
      mp.remote.set(charge.providerPaymentId, {
        ...mp.remote.get(charge.providerPaymentId)!,
        ...mpStatus.chargedBack,
      });

      await webhook(charge.providerPaymentId).expect(200);

      expect((await chargesOf(order.id))[0].status).toBe('APPROVED');
      expect(await alertsOf(charge.id)).toEqual(['PAYMENT_REVERSED']);
      expect(await orderStatus(order.id)).toBe('PAID');
    });

    it('cartão estornado antes de ser visto aprovado: o painel continua recusando marcar PAID', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.inReview };
      await payCard(order.id).expect(201);
      const [charge] = await chargesOf(order.id);
      mp.remote.set(charge.providerPaymentId, {
        ...mp.remote.get(charge.providerPaymentId)!,
        ...mpStatus.refunded,
      });
      await webhook(charge.providerPaymentId).expect(200);
      expect((await chargesOf(order.id))[0].status).toBe('REFUNDED');

      await expect(
        ctx.app.get(AdminOrdersService).updateStatus(order.id, 'PAID'),
      ).rejects.toMatchObject({ status: 409 });
      expect(await orderStatus(order.id)).toBe('PENDING_PAYMENT');
    });
  });

  describe('valor pago (decisão 20)', () => {
    it('cartão: pago acima do total (juros do cliente) paga o pedido; abaixo vira AMOUNT_MISMATCH', async () => {
      const above = await placeOrder();
      mp.card.next = { ...mpStatus.approved, paidAmountCents: above.totalCents + 1_234 };
      await payCard(above.id).expect(201);
      expect(await orderStatus(above.id)).toBe('PAID');

      const below = await placeOrder();
      mp.card.next = { ...mpStatus.approved, paidAmountCents: below.totalCents - 1 };
      await payCard(below.id).expect(201);
      expect(await orderStatus(below.id)).toBe('PENDING_PAYMENT');
      const [charge] = await chargesOf(below.id);
      expect(await alertsOf(charge.id)).toEqual(['AMOUNT_MISMATCH']);
    });

    it('Pix: valor pago diferente do total continua AMOUNT_MISMATCH, mesmo acima', async () => {
      const order = await placeOrder();
      await createPix(order.id).expect(201);
      const [pix] = await chargesOf(order.id);
      approveRemote(pix.providerPaymentId, { paidAmountCents: order.totalCents + 1_234 });

      await webhook(pix.providerPaymentId).expect(200);

      expect(await orderStatus(order.id)).toBe('PENDING_PAYMENT');
      expect(await alertsOf(pix.id)).toEqual(['AMOUNT_MISMATCH']);
    });
  });

  describe('consultas', () => {
    it('GET /payment-options: meios ligados, teto de parcelas e tentativas restantes', async () => {
      const order = await placeOrder();
      const first = await get(`/api/orders/${order.id}/payment-options`).expect(200);
      expect(paymentOptionsSchema.parse(first.body)).toEqual({
        orderId: order.id,
        orderStatus: 'PENDING_PAYMENT',
        amountCents: order.totalCents,
        expiresAt: expect.any(String),
        pix: { enabled: true },
        card: { enabled: true, maxInstallments: 6, attemptsLeft: 5 },
      });

      mp.card.next = { ...mpStatus.insufficient };
      await payCard(order.id).expect(201);
      const after = await get(`/api/orders/${order.id}/payment-options`).expect(200);
      expect(after.body.card.attemptsLeft).toBe(4);

      await get(`/api/orders/${MISSING_ID}/payment-options`).expect(404);
      await get('/api/orders/123/payment-options').expect(400);
      expect(mp.getSpy).not.toHaveBeenCalled();
    });

    it('GET /payment devolve a mais recente de qualquer meio; GET /pix só a do Pix', async () => {
      const order = await placeOrder();
      await get(`/api/orders/${order.id}/payment`).expect(404);

      await createPix(order.id).expect(201);
      const pix = await get(`/api/orders/${order.id}/payment`).expect(200);
      expect(paymentChargeSchema.parse(pix.body)).toMatchObject({
        method: 'pix',
        status: 'PENDING',
      });

      mp.card.next = { ...mpStatus.insufficient };
      await payCard(order.id).expect(201);
      const card = await get(`/api/orders/${order.id}/payment`).expect(200);
      expect(paymentChargeSchema.parse(card.body)).toMatchObject({
        method: 'credit_card',
        status: 'REJECTED',
      });
      const pixOnly = await get(`/api/orders/${order.id}/pix`).expect(200);
      expect(pixOnly.body).toMatchObject({ status: 'CANCELLED' });
      expect(pixOnly.body).not.toHaveProperty('method');
    });

    it('GET /pix de pedido só com cartão → 404', async () => {
      const order = await placeOrder();
      await payCard(order.id).expect(201);
      await get(`/api/orders/${order.id}/pix`).expect(404);
    });

    it('GET /payment confere no Mercado Pago a cobrança no cartão PENDING (sob demanda)', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.inReview };
      await payCard(order.id).expect(201);
      const [charge] = await chargesOf(order.id);
      approveRemote(charge.providerPaymentId);

      const res = await get(`/api/orders/${order.id}/payment`).expect(200);

      expect(res.body).toMatchObject({ status: 'APPROVED', orderStatus: 'PAID' });
    });

    it('admin: detalhe do pedido mostra método, parcelas, bandeira e últimos 4 dígitos', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.insufficient };
      await payCard(order.id, cardBody({ installments: 2, lastFourDigits: '1111' })).expect(201);
      mp.card.next = { ...mpStatus.approved, cardLastFour: '4242' };
      await payCard(order.id, cardBody({ installments: 4, paymentMethodId: 'visa' })).expect(201);

      const detail = await ctx.app.get(AdminOrdersService).findById(order.id);

      expect(detail.payments).toEqual([
        {
          method: 'credit_card',
          status: 'APPROVED',
          amountCents: order.totalCents,
          installments: 4,
          cardBrand: 'visa',
          cardLastFour: '4242',
          declineCode: null,
          createdAt: expect.any(String),
        },
        {
          method: 'credit_card',
          status: 'REJECTED',
          amountCents: order.totalCents,
          installments: 2,
          cardBrand: 'master',
          cardLastFour: '1111',
          declineCode: 'INSUFFICIENT_FUNDS',
          createdAt: expect.any(String),
        },
      ]);
    });
  });

  describe('conciliação', () => {
    it('cobre cartão PENDING e APPROVED com os mesmos limites', async () => {
      const pendingOrder = await placeOrder();
      mp.card.next = { ...mpStatus.inReview };
      await payCard(pendingOrder.id).expect(201);
      const [pending] = await chargesOf(pendingOrder.id);
      const approvedOrder = await placeOrder();
      mp.card.next = { ...mpStatus.approved };
      await payCard(approvedOrder.id).expect(201);
      const [approved] = await chargesOf(approvedOrder.id);
      const old = new Date(Date.now() - 7 * 60 * 60_000);
      await ctx.db
        .update(payments)
        .set({ createdAt: new Date(Date.now() - 3 * 60_000) })
        .where(eq(payments.id, pending.id));
      await ctx.db.update(payments).set({ lastCheckedAt: old }).where(eq(payments.id, approved.id));
      approveRemote(pending.providerPaymentId);
      mp.remote.set(approved.providerPaymentId, {
        ...mp.remote.get(approved.providerPaymentId)!,
        ...mpStatus.chargedBack,
      });

      const result = await ctx.app.get(PaymentReconciliationService).reconcile();

      expect(result).toEqual({ checked: 2, failed: 0 });
      expect(await orderStatus(pendingOrder.id)).toBe('PAID');
      expect(await alertsOf(approved.id)).toEqual(['PAYMENT_REVERSED']);
      // Recém-conferidos: a rodada seguinte não os consulta de novo.
      mp.getSpy.mockClear();
      expect(await ctx.app.get(PaymentReconciliationService).reconcile()).toEqual({
        checked: 0,
        failed: 0,
      });
    });

    it('a expiração do pedido cancela no Mercado Pago o cartão em análise', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.challenge };
      await payCard(order.id).expect(201);
      const [charge] = await chargesOf(order.id);
      await ctx.db
        .update(orders)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(orders.id, order.id));

      const expired = await ctx.app.get(OrdersService).expireDue();
      await ctx.app.get(PaymentReconciliationService).cancelForExpiredOrders(expired);

      expect(mp.cancelSpy).toHaveBeenCalledWith(charge.providerPaymentId);
      expect((await chargesOf(order.id))[0].status).toBe('CANCELLED');
    });
  });

  describe('dados sensíveis', () => {
    it('token do cartão, documento e access token não vão para coluna, log nem resposta, em nenhum caminho do cartão', async () => {
      const tokens: string[] = [];
      const send = async (orderId: string) => {
        const body = cardBody();
        tokens.push(body.token);
        return payCard(orderId, body);
      };
      const a = await placeOrder();
      mp.card.next = { ...mpStatus.insufficient };
      const r1 = await send(a.id);
      mp.card.next = { ...mpStatus.inReview };
      const r2 = await send(a.id);
      const r3 = await send(a.id); // 409 PAYMENT_IN_PROGRESS
      const b = await placeOrder();
      mp.cardSpy.mockRejectedValueOnce(
        new PixProviderError('Mercado Pago respondeu 400.', { noOrder: true }),
      );
      const r4 = await send(b.id);
      mp.card.next = { ...mpStatus.approved };
      const r5 = await send(b.id);
      const r6 = await payCard(b.id, { ...cardBody(), token: 'curto' });

      const raw = logs.raw();
      expect(raw).toContain('recusado'); // o caminho do cartão escreveu no log
      const dump = JSON.stringify(
        await ctx.db.execute(sql`SELECT row_to_json(p) AS r FROM payments p`),
      );
      for (const text of [
        raw,
        dump,
        ...[r1, r2, r3, r4, r5, r6].map((r) => JSON.stringify(r.body)),
      ]) {
        for (const token of tokens) expect(text).not.toContain(token);
        expect(text).not.toContain(CPF);
        expect(text).not.toContain('curto');
        expect(text).not.toContain(ACCESS_TOKEN);
      }
      expect(raw).not.toContain(customer.email);
    });
  });
});

describe('Cartão sem as variáveis do Mercado Pago', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await setupTestApp();
  });
  beforeEach(() => resetData(ctx.db));
  afterAll(() => teardownTestApp(ctx));

  it('a API sobe, o cartão responde 503 CARD_UNAVAILABLE e as opções marcam os dois desligados', async () => {
    const http = () => request(ctx.app.getHttpServer());
    const product = await ctx.db.query.products.findFirst({
      where: eq(products.slug, '05-camiseta-preta'),
      with: { variants: true },
    });
    const variantId = product!.variants[0].id;
    await ctx.db.update(variants).set({ stock: 3 }).where(eq(variants.id, variantId));
    const res = await http()
      .post('/api/orders')
      .set('X-Forwarded-For', '10.62.0.1')
      .send(await withShipping(ctx.db, { items: [{ variantId, quantity: 1 }], customer }))
      .expect(201);
    const orderId = (res.body as { id: string }).id;

    const card = await http()
      .post(`/api/orders/${orderId}/card`)
      .set('X-Forwarded-For', '10.62.0.2')
      .send(cardBody())
      .expect(503);
    expect(card.body).toMatchObject({ code: 'CARD_UNAVAILABLE' });

    const options = await http()
      .get(`/api/orders/${orderId}/payment-options`)
      .set('X-Forwarded-For', '10.62.0.3')
      .expect(200);
    expect(options.body).toMatchObject({
      pix: { enabled: false },
      card: { enabled: false, maxInstallments: 12, attemptsLeft: 5 },
    });
    expect(
      await ctx.db
        .select()
        .from(payments)
        .where(and(eq(payments.orderId, orderId))),
    ).toEqual([]);
  });
});
