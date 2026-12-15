import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { and, count, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { emailOutbox, orders, paymentAlerts, payments, products, variants } from '../src/db/schema';
import { OrderExpirationService } from '../src/orders/order-expiration.service';
import {
  PIX_PROVIDER,
  PixProviderError,
  type MercadoPagoClient,
} from '../src/payments/mercadopago.client';
import {
  PaymentReconciliationService,
  RECONCILIATION_BATCH,
} from '../src/payments/payment-reconciliation.service';
import { PaymentTransitionService } from '../src/payments/payment-transition.service';
import { RECONCILIATION_MAX_FAILURES } from '../src/payments/reconciliation-backoff';
import {
  mockMercadoPago,
  mpStatus,
  setupPixTestApp,
  signature,
  type MercadoPagoMock,
} from './pix-setup';
import { resetData, teardownTestApp, type TestContext } from './setup';
import { withShipping } from './shipping-setup';

const customer = { name: 'Ana Souza', email: 'ana@example.com', phone: '+5585999990000' };

function cardBody() {
  return {
    token: randomBytes(16).toString('hex'),
    paymentMethodId: 'master',
    paymentTypeId: 'credit_card',
    installments: 3,
    payer: { identification: { type: 'CPF', number: '12345678909' } },
    lastFourDigits: '6351',
  };
}

/**
 * Corridas do cartão (spec-045, 3ª rodada). Duas instâncias da API no mesmo Postgres: a fila em
 * memória de cada uma não enxerga a outra, então o que põe as criações em ordem é o banco.
 */
describe('Corridas do cartão (e2e)', () => {
  let ctx: TestContext;
  let other: TestContext;
  let client: MercadoPagoClient;
  let mp: MercadoPagoMock;
  let ipCounter = 0;
  const nextIp = () => `10.62.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

  beforeAll(async () => {
    ctx = await setupPixTestApp();
    other = await setupPixTestApp();
    client = ctx.app.get<MercadoPagoClient>(PIX_PROVIDER);
  });
  beforeEach(async () => {
    await resetData(ctx.db);
    await ctx.db.execute(sql`TRUNCATE payment_notifications`);
    mp = mockMercadoPago(client);
    // As duas instâncias falam com o mesmo Mercado Pago falso.
    const second = other.app.get<MercadoPagoClient>(PIX_PROVIDER);
    jest.spyOn(second, 'createPixPayment').mockImplementation((i) => client.createPixPayment(i));
    jest.spyOn(second, 'createCardPayment').mockImplementation((i) => client.createCardPayment(i));
    jest.spyOn(second, 'getPayment').mockImplementation((id) => client.getPayment(id));
    jest.spyOn(second, 'findOrderId').mockImplementation((r, d) => client.findOrderId(r, d));
    jest.spyOn(second, 'cancelPayment').mockImplementation((id) => client.cancelPayment(id));
  });
  afterEach(() => {
    // Em nenhum teste o marcador vai ao Mercado Pago como id de order.
    const ids = [...mp.getSpy.mock.calls, ...mp.cancelSpy.mock.calls].map(([id]) => id);
    jest.restoreAllMocks();
    expect(ids.filter((id) => !id.startsWith('ORD'))).toEqual([]);
  });
  afterAll(async () => {
    await teardownTestApp(other);
    await teardownTestApp(ctx);
  });

  const post = (path: string, api = ctx) =>
    request(api.app.getHttpServer()).post(path).set('X-Forwarded-For', nextIp());
  const payCard = (orderId: string, api = ctx) =>
    post(`/api/orders/${orderId}/card`, api)
      .send(cardBody())
      .then((r) => r);
  const createPix = (orderId: string, api = ctx) =>
    post(`/api/orders/${orderId}/pix`, api).then((r) => r);
  const getPayment = (orderId: string) =>
    request(ctx.app.getHttpServer())
      .get(`/api/orders/${orderId}/payment`)
      .set('X-Forwarded-For', nextIp())
      .then((r) => r);
  const webhook = (dataId: string) => {
    const requestId = randomUUID();
    return post(`/api/webhooks/mercadopago?data.id=${dataId}&type=order`)
      .set('x-request-id', requestId)
      .set('x-signature', signature(dataId, requestId))
      .send({ type: 'order', action: 'order.processed', data: { id: dataId } })
      .then((r) => r);
  };
  const reconcile = () => ctx.app.get(PaymentReconciliationService).reconcile();

  async function placeOrder() {
    const product = await ctx.db.query.products.findFirst({
      where: eq(products.slug, '05-camiseta-preta'),
      with: { variants: true },
    });
    const v = product!.variants[0];
    await ctx.db.update(variants).set({ stock: 5, reserved: 0 }).where(eq(variants.id, v.id));
    const res = await post('/api/orders')
      .send(await withShipping(ctx.db, { items: [{ variantId: v.id, quantity: 1 }], customer }))
      .expect(201);
    return { ...(res.body as { id: string; totalCents: number }), variantId: v.id };
  }
  type Placed = Awaited<ReturnType<typeof placeOrder>>;

  const stockOf = async (variantId: string) => {
    const [v] = await ctx.db
      .select({ stock: variants.stock, reserved: variants.reserved })
      .from(variants)
      .where(eq(variants.id, variantId));
    return v;
  };
  const orderStatus = async (id: string) =>
    (await ctx.db.query.orders.findFirst({ where: eq(orders.id, id) }))?.status;
  const charges = (orderId: string, method: 'pix' | 'credit_card') =>
    ctx.db.query.payments.findMany({
      where: and(eq(payments.orderId, orderId), eq(payments.method, method)),
      orderBy: (p, { asc }) => [asc(p.createdAt)],
    });
  const cardOf = async (orderId: string) => (await charges(orderId, 'credit_card'))[0];
  const alertsOf = async (paymentId: string) =>
    (await ctx.db.select().from(paymentAlerts).where(eq(paymentAlerts.paymentId, paymentId))).map(
      (a) => a.alert,
    );
  const emailsOf = async (orderId: string) => {
    const [{ n }] = await ctx.db
      .select({ n: count() })
      .from(emailOutbox)
      .where(eq(emailOutbox.orderId, orderId));
    return n;
  };
  const expectSoldOnce = async (order: Placed) => {
    expect(await orderStatus(order.id)).toBe('PAID');
    expect(await stockOf(order.variantId)).toEqual({ stock: 4, reserved: 0 });
    expect(await emailsOf(order.id)).toBe(1);
  };
  const approve = (id: string) => {
    const current = mp.remote.get(id)!;
    mp.remote.set(id, {
      ...current,
      ...mpStatus.approved,
      paidAmountCents: current.amountCents,
      dateLastUpdated: new Date(),
    });
  };
  /** Envelhece a cobrança e a deixa na vez de ser consultada. */
  const age = (paymentId: string, minutes: number) =>
    ctx.db
      .update(payments)
      .set({
        createdAt: new Date(Date.now() - minutes * 60_000),
        lastCheckedAt: null,
        nextCheckAt: sql`CASE WHEN ${payments.nextCheckAt} IS NULL THEN NULL ELSE now() END`,
      })
      .where(eq(payments.id, paymentId));
  /** O Mercado Pago cria a order, e a resposta não chega à loja. */
  const loseResponse = () => {
    const create = mp.cardSpy.getMockImplementation()!;
    mp.cardSpy.mockImplementationOnce(async (input) => {
      await create(input);
      throw new PixProviderError('Mercado Pago indisponível (tempo esgotado).');
    });
  };
  /** Roda `during` com a order já criada no Mercado Pago e a resposta ainda a caminho. */
  const duringCall = (during: (remoteId: string) => Promise<unknown>) => {
    const create = mp.cardSpy.getMockImplementation()!;
    mp.cardSpy.mockImplementationOnce(async (input) => {
      const created = await create(input);
      await during(created.id);
      return created;
    });
  };
  const waitForLock = async (locktype: 'advisory' | 'relation', n = 1) => {
    for (let i = 0; i < 80; i++) {
      const { rows } = await ctx.db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = ${locktype} AND NOT granted`,
      );
      if (rows[0].n >= n) return true;
      await sleep(20);
    }
    return false;
  };
  const holdLock = <T>(orderId: string, fn: () => Promise<T>) =>
    ctx.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`otilc-pix-create:${orderId}`}, 0))`,
      );
      return fn();
    });

  describe('resposta do Mercado Pago perdida (R1)', () => {
    it('a cobrança fica PENDING, bloqueia Pix e cartão, e o GET /payment a recupera', async () => {
      const order = await placeOrder();
      loseResponse();

      const res = await payCard(order.id);

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'PENDING', orderStatus: 'PENDING_PAYMENT' });
      expect(await createPix(order.id)).toMatchObject({
        status: 409,
        body: { code: 'PAYMENT_IN_PROGRESS' },
      });
      expect(await payCard(order.id)).toMatchObject({
        status: 409,
        body: { code: 'PAYMENT_IN_PROGRESS' },
      });
      expect(mp.createSpy).not.toHaveBeenCalled();
      expect(mp.cardSpy).toHaveBeenCalledTimes(1);

      const latest = await getPayment(order.id);

      expect(latest.body).toMatchObject({ status: 'APPROVED', orderStatus: 'PAID' });
      const [remote] = [...mp.remote.values()];
      expect(await charges(order.id, 'credit_card')).toMatchObject([
        { providerPaymentId: remote.id, status: 'APPROVED', installments: 3, cardLastFour: '6351' },
      ]);
      await expectSoldOnce(order);
    });

    it('a conciliação recupera a cobrança', async () => {
      const order = await placeOrder();
      loseResponse();
      await payCard(order.id);
      await age((await cardOf(order.id)).id, 3);

      expect(await reconcile()).toEqual({ checked: 1, failed: 0 });

      expect((await cardOf(order.id)).status).toBe('APPROVED');
      await expectSoldOnce(order);
    });

    it('o webhook da order que a loja não conhecia recupera a cobrança', async () => {
      const order = await placeOrder();
      loseResponse();
      await payCard(order.id);
      const [remote] = [...mp.remote.values()];

      expect((await webhook(remote.id)).status).toBe(200);

      expect(await cardOf(order.id)).toMatchObject({
        providerPaymentId: remote.id,
        status: 'APPROVED',
      });
      expect(mp.findSpy).not.toHaveBeenCalled();
      await expectSoldOnce(order);
    });

    it('webhook de order que não é de nenhuma cobrança segue ignorado com 200', async () => {
      const order = await placeOrder();
      mp.cardSpy.mockRejectedValueOnce(new PixProviderError('Mercado Pago indisponível (rede).'));
      await payCard(order.id);

      expect((await webhook('ORD00000000000000000000999999')).status).toBe(200);

      expect(await cardOf(order.id)).toMatchObject({ status: 'PENDING' });
    });

    it('webhook recuperando × resposta do POST, ao mesmo tempo: uma venda, sem 500', async () => {
      for (let round = 0; round < 12; round++) {
        const order = await placeOrder();
        let notified: ReturnType<typeof webhook> | undefined;
        // O webhook gasta uns 10 ms no GET da order: a espera varia para cruzar com a resposta.
        duringCall(async (id) => {
          notified = webhook(id);
          await sleep(8 + round * 2);
        });

        const res = await payCard(order.id);

        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ status: 'APPROVED', orderStatus: 'PAID' });
        expect((await notified)?.status).toBe(200);
        expect(await charges(order.id, 'credit_card')).toHaveLength(1);
        await expectSoldOnce(order);
      }
    });

    it('sem order no Mercado Pago: bloqueia por 2 min, depois libera; a tentativa não conta nas 5', async () => {
      const order = await placeOrder();
      mp.cardSpy.mockRejectedValueOnce(new PixProviderError('Mercado Pago indisponível (rede).'));
      expect((await payCard(order.id)).status).toBe(201);
      const card = await cardOf(order.id);

      expect((await getPayment(order.id)).body).toMatchObject({ status: 'PENDING' });
      expect((await createPix(order.id)).status).toBe(409);

      await age(card.id, 3);
      expect((await getPayment(order.id)).body).toMatchObject({ status: 'CANCELLED' });

      const options = await request(ctx.app.getHttpServer()).get(
        `/api/orders/${order.id}/payment-options`,
      );
      expect(options.body.card).toMatchObject({ attemptsLeft: 5 });
      expect((await createPix(order.id)).status).toBe(201);
    });

    it('busca que falha não libera o pedido; no teto de falhas, RECONCILIATION_STOPPED', async () => {
      const order = await placeOrder();
      loseResponse();
      await payCard(order.id);
      const card = await cardOf(order.id);
      mp.findSpy.mockRejectedValue(new PixProviderError('Mercado Pago respondeu 500.'));

      for (let i = 0; i < RECONCILIATION_MAX_FAILURES; i++) {
        await age(card.id, 3);
        expect(await reconcile()).toEqual({ checked: 1, failed: 1 });
      }

      expect(await cardOf(order.id)).toMatchObject({ status: 'PENDING' });
      expect(await alertsOf(card.id)).toEqual(['RECONCILIATION_STOPPED']);
      expect((await createPix(order.id)).status).toBe(409);
    });

    it('order que aparece depois da liberação, com o pedido já pago por Pix → DUPLICATE_PAYMENT', async () => {
      const order = await placeOrder();
      loseResponse();
      await payCard(order.id);
      const card = await cardOf(order.id);
      const remoteId = [...mp.remote.keys()][0];
      mp.findSpy.mockResolvedValueOnce(null);
      await age(card.id, 3);
      expect((await getPayment(order.id)).body).toMatchObject({ status: 'CANCELLED' });

      expect((await createPix(order.id)).status).toBe(201);
      const [pix] = await charges(order.id, 'pix');
      approve(pix.providerPaymentId);
      expect((await webhook(pix.providerPaymentId)).status).toBe(200);
      await expectSoldOnce(order);

      await age(card.id, 10);
      await reconcile();

      expect(await cardOf(order.id)).toMatchObject({
        providerPaymentId: remoteId,
        status: 'APPROVED',
      });
      expect(await alertsOf(card.id)).toEqual(['DUPLICATE_PAYMENT']);
      await expectSoldOnce(order);
    });

    it('order em análise que aparece depois da liberação volta a PENDING; com Pix vivo, segue acompanhada até decidir', async () => {
      mp.card.next = { ...mpStatus.inReview };
      const free = await placeOrder();
      loseResponse();
      await payCard(free.id);
      mp.findSpy.mockResolvedValueOnce(null);
      await age((await cardOf(free.id)).id, 3);
      await reconcile();
      expect((await cardOf(free.id)).status).toBe('CANCELLED');
      await age((await cardOf(free.id)).id, 10);
      await reconcile();
      expect((await cardOf(free.id)).status).toBe('PENDING');
      expect((await createPix(free.id)).status).toBe(409);

      const busy = await placeOrder();
      loseResponse();
      await payCard(busy.id);
      const { id } = await cardOf(busy.id);
      mp.findSpy.mockResolvedValueOnce(null);
      await age(id, 3);
      await getPayment(busy.id);
      expect((await createPix(busy.id)).status).toBe(201);
      for (let i = 0; i < 2; i++) {
        await age(id, 10);
        await reconcile();
        const card = await cardOf(busy.id);
        expect(card).toMatchObject({ status: 'CANCELLED', nextCheckAt: expect.any(Date) });
        expect(card.providerPaymentId).toMatch(/^ORD/);
      }
      approve((await cardOf(busy.id)).providerPaymentId);
      await age(id, 20);
      await reconcile();
      expect(await cardOf(busy.id)).toMatchObject({ status: 'APPROVED', nextCheckAt: null });
      await expectSoldOnce(busy);
    });

    it.each([
      ['pedido livre → paga o pedido', false],
      ['pedido já pago por Pix → 409 e DUPLICATE_PAYMENT', true],
    ])('resposta que chega depois da liberação ainda vale: %s', async (_name, paidByPix) => {
      const order = await placeOrder();
      duringCall(async () => {
        const card = await cardOf(order.id);
        mp.findSpy.mockResolvedValueOnce(null);
        await age(card.id, 3);
        expect((await getPayment(order.id)).body).toMatchObject({ status: 'CANCELLED' });
        if (!paidByPix) return;
        // Pela outra instância: nesta, a fila em memória do pedido ainda espera o cartão.
        expect((await createPix(order.id, other)).status).toBe(201);
        const [pix] = await charges(order.id, 'pix');
        approve(pix.providerPaymentId);
        await webhook(pix.providerPaymentId);
      });

      const res = await payCard(order.id);

      expect(res.status).toBe(paidByPix ? 409 : 201);
      const card = await cardOf(order.id);
      expect(card.status).toBe('APPROVED');
      expect(await alertsOf(card.id)).toEqual(paidByPix ? ['DUPLICATE_PAYMENT'] : []);
      await expectSoldOnce(order);
    });

    it('queda da API entre gravar e chamar o Mercado Pago: bloqueia, libera depois de 2 min e o cliente paga', async () => {
      const order = await placeOrder();
      // A outra instância grava a cobrança e "morre": a chamada nunca sai nem volta.
      let die = () => {};
      mp.cardSpy.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            die = () => reject(new PixProviderError('processo encerrado'));
          }),
      );
      const dead = payCard(order.id, other);
      try {
        for (let i = 0; i < 100 && !(await cardOf(order.id)); i++) await sleep(20);
        const card = await cardOf(order.id);
        expect(card).toMatchObject({ status: 'PENDING' });
        expect(mp.remote.size).toBe(0);
        expect((await createPix(order.id)).status).toBe(409);

        await age(card.id, 3);
        expect(await reconcile()).toEqual({ checked: 1, failed: 0 });

        expect((await cardOf(order.id)).status).toBe('CANCELLED');
        const paid = await payCard(order.id);
        expect(paid).toMatchObject({ status: 201, body: { orderStatus: 'PAID' } });
        await expectSoldOnce(order);
      } finally {
        die();
        await dead;
      }
    });

    it('pedido expira com a tentativa incerta, e a order aparece depois → PAID_AFTER_EXPIRY', async () => {
      const order = await placeOrder();
      loseResponse();
      await payCard(order.id);
      const card = await cardOf(order.id);
      await age(card.id, 3);
      await ctx.db
        .update(orders)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(orders.id, order.id));
      mp.findSpy.mockResolvedValueOnce(null);

      await ctx.app.get(OrderExpirationService).run();

      expect(await orderStatus(order.id)).toBe('EXPIRED');
      expect((await cardOf(order.id)).status).toBe('CANCELLED');

      await age(card.id, 10);
      await reconcile();

      expect(await cardOf(order.id)).toMatchObject({ status: 'APPROVED' });
      expect(await alertsOf(card.id)).toEqual(['PAID_AFTER_EXPIRY']);
      expect(await orderStatus(order.id)).toBe('EXPIRED');
      expect(await stockOf(order.variantId)).toEqual({ stock: 5, reserved: 0 });
    });

    it('painel: com a tentativa incerta, marcar pago → 502 e nada muda; com a order achada e paga → 409', async () => {
      const admin = ctx.app.get(AdminOrdersService);
      const order = await placeOrder();
      loseResponse();
      await payCard(order.id);
      mp.findSpy.mockResolvedValueOnce(null);

      await expect(admin.updateStatus(order.id, 'PAID')).rejects.toMatchObject({ status: 502 });
      expect(await orderStatus(order.id)).toBe('PENDING_PAYMENT');

      await expect(admin.updateStatus(order.id, 'CANCELED')).rejects.toMatchObject({
        status: 409,
      });
      await expectSoldOnce(order);
    });

    it('tentativas liberadas não tiram lugar das cobranças normais, não geram alerta e saem em 24 h', async () => {
      const order = await placeOrder();
      const base = { orderId: order.id, method: 'credit_card', amountCents: order.totalCents };
      const released = Array.from({ length: RECONCILIATION_BATCH }, () => {
        const id = randomUUID();
        return {
          ...base,
          id,
          providerPaymentId: `SEM-ORDER-${id}`,
          status: 'CANCELLED' as const,
          installments: 1,
          cardBrand: 'master',
          expiresAt: new Date(),
          createdAt: new Date(Date.now() - 60 * 60_000),
          nextCheckAt: new Date(Date.now() - 1000),
          checkFailures: RECONCILIATION_MAX_FAILURES - 1,
        };
      });
      await ctx.db.insert(payments).values(released);
      // Conferida há uma hora: pela ordem antiga, as nunca conferidas passariam na frente.
      const pixOrder = await placeOrder();
      await createPix(pixOrder.id);
      const [pix] = await charges(pixOrder.id, 'pix');
      await ctx.db
        .update(payments)
        .set({
          createdAt: new Date(Date.now() - 2 * 60 * 60_000),
          lastCheckedAt: new Date(Date.now() - 60 * 60_000),
        })
        .where(eq(payments.id, pix.id));
      approve(pix.providerPaymentId);

      expect(await reconcile()).toEqual({ checked: RECONCILIATION_BATCH, failed: 0 });

      expect((await charges(pixOrder.id, 'pix'))[0].status).not.toBe('PENDING');
      expect(mp.findSpy).toHaveBeenCalledTimes(RECONCILIATION_BATCH - 1);
      const rows = await charges(order.id, 'credit_card');
      const checked = rows.filter((r) => r.lastCheckedAt);
      for (const row of checked) {
        expect(row.checkFailures).toBe(RECONCILIATION_MAX_FAILURES - 1);
        expect(row.nextCheckAt!.getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);
        expect(await alertsOf(row.id)).toEqual([]);
      }

      await ctx.db
        .update(payments)
        .set({
          createdAt: new Date(Date.now() - 25 * 60 * 60_000),
          lastCheckedAt: null,
          nextCheckAt: new Date(Date.now() - 1000),
        })
        .where(eq(payments.orderId, order.id));
      mp.findSpy.mockClear();
      await reconcile();
      expect(mp.findSpy).not.toHaveBeenCalled();
    });
  });

  describe('pedido pago pelo Pix enquanto o cartão confere (R2)', () => {
    const expectCardRefused = async (order: Placed, res: request.Response) => {
      expect(res).toMatchObject({ status: 409, body: { code: 'ORDER_NOT_PAYABLE' } });
      expect(mp.cardSpy).not.toHaveBeenCalled();
      expect(await charges(order.id, 'credit_card')).toEqual([]);
    };

    it('Pix já fora de PENDING na leitura: 409, cartão não cobrado', async () => {
      const order = await placeOrder();
      await createPix(order.id);
      const [pix] = await charges(order.id, 'pix');

      let free = () => {};
      const released = new Promise<void>((resolve) => (free = resolve));
      let posting: ReturnType<typeof payCard> | undefined;
      const holding = holdLock(order.id, async () => {
        posting = payCard(order.id);
        expect(await waitForLock('advisory')).toBe(true);
        await released;
      });
      // O POST espera a trava do pedido. A tabela de cobranças é travada antes de soltá-la: ele para
      // na leitura das cobranças, e o pagamento pelo Pix é commitado nesse ponto.
      for (let i = 0; i < 200 && !posting; i++) await sleep(10);
      try {
        await ctx.db.transaction(async (tx) => {
          // Sem a trava do pedido o teste falha em vez de pendurar a suíte.
          await tx.execute(sql`SET LOCAL lock_timeout = '1s'`);
          await tx.execute(sql`LOCK TABLE payments IN ACCESS EXCLUSIVE MODE`);
          free();
          await holding;
          expect(await waitForLock('relation')).toBe(true);
          await tx
            .update(payments)
            .set({ status: 'APPROVED', approvedAt: new Date() })
            .where(eq(payments.id, pix.id));
          await tx.update(orders).set({ status: 'PAID' }).where(eq(orders.id, order.id));
        });
      } finally {
        free();
        await holding.catch(() => undefined);
      }

      await expectCardRefused(order, (await posting)!);
    });

    /** Roda `pay` entre a leitura do Pix PENDING pelo cartão e o cancelamento dele. */
    const beforeCancel = (pay: () => Promise<unknown>) => {
      const service = ctx.app.get(PaymentReconciliationService);
      const real = service.cancelPendingCharge.bind(service);
      const results: string[] = [];
      jest.spyOn(service, 'cancelPendingCharge').mockImplementationOnce(async (...args) => {
        await pay();
        const result = await real(...args);
        results.push(result);
        return result;
      });
      return results;
    };

    it('webhook do Pix aprova antes do cancelamento (no_charge): 409, cartão não cobrado', async () => {
      const order = await placeOrder();
      await createPix(order.id);
      const [pix] = await charges(order.id, 'pix');
      const results = beforeCancel(() => {
        approve(pix.providerPaymentId);
        return webhook(pix.providerPaymentId);
      });

      const res = await payCard(order.id);

      expect(results).toEqual(['no_charge']);
      await expectCardRefused(order, res);
      await expectSoldOnce(order);
    });

    it.each([
      ['GET /payment', (orderId: string) => getPayment(orderId) as Promise<unknown>],
      ['conciliação', () => reconcile() as Promise<unknown>],
    ])(
      '%s já leu o Pix como aprovado e grava no meio: 409, cartão não cobrado',
      async (_name, start) => {
        const order = await placeOrder();
        await createPix(order.id);
        const [pix] = await charges(order.id, 'pix');
        await age(pix.id, 3);
        approve(pix.providerPaymentId);
        // A consulta volta aprovada do Mercado Pago e fica parada antes de gravar.
        const read = mp.getSpy.getMockImplementation()!;
        let write = () => {};
        const held = new Promise<void>((resolve) => (write = resolve));
        mp.getSpy.mockImplementationOnce(async (id) => {
          const remote = await read(id);
          await held;
          return remote;
        });
        const reading = start(order.id);
        for (let i = 0; i < 400 && mp.getSpy.mock.calls.length === 0; i++) await sleep(5);
        const results = beforeCancel(async () => {
          write();
          await reading;
        });

        const res = await payCard(order.id);

        expect(results).toEqual(['no_charge']);
        await expectCardRefused(order, res);
        await expectSoldOnce(order);
      },
    );
  });

  describe('prazo do pedido (R3, F1 e F2)', () => {
    it('aprovado antes do vencimento e gravado depois dele: pedido PAID e resposta 201', async () => {
      const order = await placeOrder();
      duringCall(async (id) => {
        const approvedAt = mp.remote.get(id)!.dateLastUpdated!;
        await ctx.db
          .update(orders)
          .set({ expiresAt: new Date(approvedAt.getTime() + 5) })
          .where(eq(orders.id, order.id));
        await sleep(30);
      });

      const res = await payCard(order.id);

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'APPROVED', orderStatus: 'PAID' });
      await expectSoldOnce(order);
    });

    it('expiração × webhook que aprova o cartão, ao mesmo tempo: PAID ou EXPIRED, nunca os dois', async () => {
      for (let round = 0; round < 20; round++) {
        const order = await placeOrder();
        mp.card.next = { ...mpStatus.challenge };
        await payCard(order.id);
        const card = await cardOf(order.id);
        approve(card.providerPaymentId);
        const approvedAt = mp.remote.get(card.providerPaymentId)!.dateLastUpdated!;
        await ctx.db.update(orders).set({ expiresAt: approvedAt }).where(eq(orders.id, order.id));
        await sleep(2);

        const job = sleep(round % 2 === 0 ? 0 : 12).then(() =>
          ctx.app.get(OrderExpirationService).run(),
        );
        const [notified] = await Promise.all([webhook(card.providerPaymentId), job]);

        expect(notified.status).toBe(200);
        const status = await orderStatus(order.id);
        expect((await cardOf(order.id)).status).toBe('APPROVED');
        if (status === 'PAID') {
          await expectSoldOnce(order);
          expect(await alertsOf(card.id)).toEqual([]);
        } else {
          expect(status).toBe('EXPIRED');
          expect(await stockOf(order.variantId)).toEqual({ stock: 5, reserved: 0 });
          expect(await emailsOf(order.id)).toBe(0);
          expect(await alertsOf(card.id)).toEqual(['PAID_AFTER_EXPIRY']);
        }
      }
    }, 30_000);

    const expireNow = async (orderId: string) => {
      await ctx.db
        .update(orders)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(orders.id, orderId));
      await ctx.app.get(OrderExpirationService).run();
    };

    it('pedido expira com o cartão sendo cobrado e aprovado → 409, PAID_AFTER_EXPIRY, estoque devolvido', async () => {
      const order = await placeOrder();
      // A order ainda não aparece na busca que a expiração faz.
      mp.findSpy.mockResolvedValueOnce(null);
      duringCall(() => expireNow(order.id));

      const res = await payCard(order.id);

      expect(res).toMatchObject({ status: 409, body: { code: 'ORDER_NOT_PAYABLE' } });
      const card = await cardOf(order.id);
      expect(card).toMatchObject({ status: 'APPROVED' });
      expect(card.providerPaymentId).toMatch(/^ORD/);
      expect(await alertsOf(card.id)).toEqual(['PAID_AFTER_EXPIRY']);
      expect(await orderStatus(order.id)).toBe('EXPIRED');
      expect(await stockOf(order.variantId)).toEqual({ stock: 5, reserved: 0 });
      expect(await emailsOf(order.id)).toBe(0);
    });

    it('pedido expira com o cartão sendo criado e pendente → 409 e a order cancelada no Mercado Pago', async () => {
      const order = await placeOrder();
      mp.card.next = { ...mpStatus.challenge };
      mp.findSpy.mockResolvedValueOnce(null);
      duringCall(() => expireNow(order.id));

      const res = await payCard(order.id);

      expect(res).toMatchObject({ status: 409, body: { code: 'ORDER_NOT_PAYABLE' } });
      const card = await cardOf(order.id);
      expect(card.status).toBe('CANCELLED');
      expect(mp.remote.get(card.providerPaymentId)).toMatchObject({ status: 'canceled' });
    });
  });

  describe('duas cobranças ao mesmo tempo', () => {
    const cardOrders = () => [...mp.remote.values()].filter((p) => p.externalReference !== null);

    it('dois cartões aprovados, uma ou duas instâncias: uma cobrança no Mercado Pago, um 201 e um 409', async () => {
      for (let round = 0; round < 6; round++) {
        const order = await placeOrder();
        mp.remote.clear();
        mp.cardSpy.mockClear();

        const results = await Promise.all([
          payCard(order.id),
          payCard(order.id, round % 2 === 0 ? ctx : other),
        ]);

        expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
        expect(mp.cardSpy).toHaveBeenCalledTimes(1);
        expect(cardOrders()).toHaveLength(1);
        expect(await charges(order.id, 'credit_card')).toMatchObject([{ status: 'APPROVED' }]);
        await expectSoldOnce(order);
      }
    });

    it('trava do pedido segurada por fora: as duas instâncias esperam no banco, e só uma cobra', async () => {
      const order = await placeOrder();
      await createPix(order.id);
      const { posts, queued } = await holdLock(order.id, async () => {
        // Embrulhado: devolver as promessas direto faria a transação esperar as respostas.
        const posts = [payCard(order.id), payCard(order.id, other)];
        const queued = await waitForLock('advisory', 2);
        expect(mp.cancelSpy).not.toHaveBeenCalled();
        expect(mp.cardSpy).not.toHaveBeenCalled();
        return { posts, queued };
      });
      const results = await Promise.all(posts);

      expect(queued).toBe(true);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(mp.cancelSpy).toHaveBeenCalledTimes(1);
      expect(mp.cardSpy).toHaveBeenCalledTimes(1);
      await expectSoldOnce(order);
    });

    it('Pix × cartão, em instâncias diferentes: nunca um Pix pagável com o cartão cobrado ou em análise', async () => {
      for (let round = 0; round < 10; round++) {
        const order = await placeOrder();
        mp.remote.clear();
        mp.card.next = { ...(round % 2 === 0 ? mpStatus.approved : mpStatus.inReview) };

        const pixFirst = round % 4 < 2;
        await Promise.all([
          createPix(order.id, other),
          sleep(pixFirst ? 6 : 0).then(() => payCard(order.id)),
        ]);

        const remote = [...mp.remote.values()];
        const payablePix = remote.filter(
          (p) => p.externalReference === order.id && p.status === 'action_required',
        );
        const liveCards = remote.filter(
          (p) =>
            p.externalReference?.startsWith('card-') &&
            ['processed', 'processing'].includes(p.status),
        );
        expect(payablePix.length + liveCards.length).toBe(1);
      }
    });

    it('webhook × resposta do POST com a order já gravada: estoque e e-mail uma vez só', async () => {
      const transition = ctx.app.get(PaymentTransitionService);
      const real = transition.syncFrom.bind(transition);
      for (let round = 0; round < 12; round++) {
        const order = await placeOrder();
        let notified: ReturnType<typeof webhook>[] = [];
        // A order acabou de ser gravada; os webhooks saem junto com a transição da resposta, que
        // espera o tempo do GET deles para as três chegarem ao banco ao mesmo tempo.
        jest.spyOn(transition, 'syncFrom').mockImplementationOnce(async (remote) => {
          notified = [webhook(remote.id), webhook(remote.id)];
          await sleep(14 + (round % 6) * 2);
          return real(remote);
        });

        const res = await payCard(order.id);

        expect(res).toMatchObject({ status: 201, body: { orderStatus: 'PAID' } });
        expect((await Promise.all(notified)).map((r) => r.status)).toEqual([200, 200]);
        await expectSoldOnce(order);
        expect(await alertsOf((await cardOf(order.id)).id)).toEqual([]);
      }
    });
  });
});
