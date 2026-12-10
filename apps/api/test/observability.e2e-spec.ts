import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { DB, type Database } from '../src/db/client';
import { orders, paymentNotifications, payments, products, variants } from '../src/db/schema';
import { runJob } from '../src/observability/job-context';
import { PIX_PROVIDER, type MercadoPagoClient } from '../src/payments/mercadopago.client';
import { PaymentReconciliationService } from '../src/payments/payment-reconciliation.service';
import { captureLogs, type LogLine } from './log-capture';
import {
  mockMercadoPago,
  mpStatus,
  setupPixTestApp,
  signature,
  type MercadoPagoMock,
} from './pix-setup';
import { resetData, teardownTestApp, type TestContext } from './setup';
import { withShipping } from './shipping-setup';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const customer = { name: 'Caio Rocha', email: 'caio.rocha@example.com', phone: '+5585999990002' };

/** Linha do log automático de requisição (a que tem `req` e `res`). */
const isRequestLine = (line: LogLine) => line.req !== undefined && line.res !== undefined;
const pathOf = (line: LogLine) => (line.req as { path?: string } | undefined)?.path;

describe('Observabilidade da API (spec-040, integração com Postgres)', () => {
  const logs = captureLogs();
  let ctx: TestContext;
  let client: MercadoPagoClient;
  let mp: MercadoPagoMock;
  let ipCounter = 0;
  const nextIp = () => `10.80.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

  beforeAll(async () => {
    ctx = await setupPixTestApp({}, { logStream: logs.stream });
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

  async function variantId(slug = '05-camiseta-preta'): Promise<string> {
    const product = await ctx.db.query.products.findFirst({
      where: eq(products.slug, slug),
      with: { variants: true },
    });
    if (!product) throw new Error(`produto ${slug} ausente na seed`);
    const [v] = product.variants;
    await ctx.db.update(variants).set({ stock: 5 }).where(eq(variants.id, v.id));
    return v.id;
  }

  async function orderWithPix(): Promise<{ orderId: string; paymentId: string }> {
    const res = await http()
      .post('/api/orders')
      .set('X-Forwarded-For', nextIp())
      .send(
        await withShipping(ctx.db, {
          items: [{ variantId: await variantId(), quantity: 1 }],
          customer,
        }),
      )
      .expect(201);
    const orderId = (res.body as { id: string }).id;
    await http().post(`/api/orders/${orderId}/pix`).set('X-Forwarded-For', nextIp()).expect(201);
    // A conciliação ignora cobranças com menos de 2 minutos.
    await ctx.db
      .update(payments)
      .set({ createdAt: new Date(Date.now() - 5 * 60_000) })
      .where(eq(payments.orderId, orderId));
    const [payment] = await ctx.db.select().from(payments).where(eq(payments.orderId, orderId));
    return { orderId, paymentId: payment.providerPaymentId };
  }

  const approve = (id: string) =>
    mp.remote.set(id, { ...mp.remote.get(id)!, ...mpStatus.approved, dateLastUpdated: new Date() });

  describe('id de correlação', () => {
    it('POST /api/orders com x-correlation-id devolve o mesmo id e toda linha da requisição o traz', async () => {
      const res = await http()
        .post('/api/orders')
        .set('X-Forwarded-For', nextIp())
        .set('x-correlation-id', 'teste-corr-1')
        .set('User-Agent', 'teste-agente/1.0')
        .send(
          await withShipping(ctx.db, {
            items: [{ variantId: await variantId(), quantity: 1 }],
            customer,
          }),
        )
        .expect(201);

      expect(res.headers['x-request-id']).toBe('teste-corr-1');
      const own = logs.lines.filter((l) => l.correlationId === 'teste-corr-1');
      const service = own.find((l) => l.context === 'OrdersService');
      expect(service?.msg).toMatch(/^Pedido \d+ criado \(/);
      const requestLine = own.find(isRequestLine);
      expect(requestLine).toMatchObject({
        level: 'info',
        req: { method: 'POST', path: '/api/orders', userAgent: 'teste-agente/1.0' },
        res: { statusCode: 201 },
        responseTime: expect.any(Number),
      });
      // O log de requisição leva só método, caminho e user-agent: nada de corpo nem cabeçalhos.
      expect(Object.keys(requestLine?.req as object).sort()).toEqual([
        'method',
        'path',
        'userAgent',
      ]);
      expect(Object.keys(requestLine?.res as object)).toEqual(['statusCode']);
      // Nenhuma linha da requisição ficou sem o id.
      const all = logs.lines.filter((l) => l.context === 'OrdersService' || isRequestLine(l));
      expect(all.every((l) => l.correlationId === 'teste-corr-1')).toBe(true);
    });

    it('sem x-correlation-id, usa o x-request-id de quem chamou (a loja, spec-041)', async () => {
      const res = await http().get('/api/products').set('x-request-id', 'web.req_42').expect(200);
      expect(res.headers['x-request-id']).toBe('web.req_42');
    });

    it('sem cabeçalho, a resposta traz um UUID; com id fora da regex, a API gera outro', async () => {
      const none = await http().get('/api/products').expect(200);
      expect(none.headers['x-request-id']).toMatch(UUID);

      // A quebra de linha o cliente HTTP do Node nem envia; ela fica no teste unitário da regex.
      for (const invalid of ['x'.repeat(200), 'a b', 'id;drop', '"><script>']) {
        const res = await http().get('/api/products').set('x-correlation-id', invalid).expect(200);
        const id = String(res.headers['x-request-id']);
        expect(id).toMatch(UUID);
        expect(logs.raw()).not.toContain(invalid);
        expect(logs.lines.filter(isRequestLine).at(-1)?.correlationId).toBe(id);
      }
      expect(logs.raw()).not.toMatch(/x{200}/);
    });

    it('caminho no log sem query string', async () => {
      await http().get('/api/products?categoria=tenis&busca=caio.rocha@example.com').expect(200);
      const line = logs.lines.find(isRequestLine);
      expect(pathOf(line ?? {})).toBe('/api/products');
      expect(logs.raw()).not.toMatch(/categoria=|caio\.rocha/);
    });
  });

  describe('webhook do Mercado Pago', () => {
    function webhook(dataId: string, requestId: string, sig = signature(dataId, requestId)) {
      return http()
        .post(`/api/webhooks/mercadopago?data.id=${dataId}&type=order`)
        .set('X-Forwarded-For', nextIp())
        .set('x-request-id', requestId)
        .set('x-correlation-id', 'teste-corr-mp')
        .set('x-signature', sig)
        .send({ type: 'order', action: 'order.processed', data: { id: dataId } });
    }

    it('x-request-id do MP valida a assinatura e deduplica; vai ao log como mpRequestId; correlação é outro UUID', async () => {
      const { orderId, paymentId } = await orderWithPix();
      approve(paymentId);
      const mpRequestId = randomUUID();
      logs.clear();

      // Assinatura de outro x-request-id: recusada, nada gravado.
      await webhook(paymentId, mpRequestId, signature(paymentId, randomUUID())).expect(401);
      expect(await ctx.db.select().from(paymentNotifications)).toHaveLength(0);

      const first = await webhook(paymentId, mpRequestId).expect(200);
      const again = await webhook(paymentId, mpRequestId).expect(200);

      const [order] = await ctx.db.select().from(orders).where(eq(orders.id, orderId));
      expect(order.status).toBe('PAID');
      // Mesmo x-request-id do MP: uma notificação só.
      expect(await ctx.db.select().from(paymentNotifications)).toHaveLength(1);

      for (const res of [first, again]) {
        const id = String(res.headers['x-request-id']);
        expect(id).toMatch(UUID);
        expect(id).not.toBe(mpRequestId);
        expect(id).not.toBe('teste-corr-mp');
      }
      expect(first.headers['x-request-id']).not.toBe(again.headers['x-request-id']);

      const lines = logs.lines.filter((l) => isRequestLine(l) && l.mpRequestId === mpRequestId);
      expect(lines.map((l) => l.correlationId)).toEqual(
        expect.arrayContaining([first.headers['x-request-id'], again.headers['x-request-id']]),
      );
      // O id do MP nunca vira correlationId, e o corpo e a assinatura não entram no log.
      expect(logs.lines.some((l) => l.correlationId === mpRequestId)).toBe(false);
      expect(logs.raw()).not.toMatch(/order\.processed|v1=/);
    });
  });

  describe('redact', () => {
    // Valores inventados na hora, um por campo, para procurar na saída capturada.
    const secret = {
      bearer: `bearer-${randomUUID()}`,
      session: `sessao${randomUUID().replace(/-/g, '')}`,
      signature: `assinatura-${randomUUID()}`,
      password: `teste-senha-${randomUUID()}`,
      email: 'sigiloso.caio@example.com',
      phone: '+5585988887777',
    };

    it('requisições com Authorization, cookie, x-signature e corpo sensível não deixam nada no log', async () => {
      await http()
        .post('/api/admin/session')
        .set('Origin', 'http://localhost:3000')
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${secret.bearer}`)
        .set('Cookie', `admin_session=${secret.session}`)
        .set('x-signature', secret.signature)
        .send({ email: secret.email, password: secret.password })
        .expect(401);
      await http()
        .post('/api/orders')
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${secret.bearer}`)
        .set('Cookie', `admin_session=${secret.session}`)
        .send(
          await withShipping(ctx.db, {
            items: [{ variantId: await variantId(), quantity: 1 }],
            customer: { name: 'Caio', email: secret.email, phone: secret.phone },
          }),
        )
        .expect(201);
      await http()
        .get('/api/admin/me')
        .set('Cookie', `admin_session=${secret.session}`)
        .expect(401);

      const logger = new Logger('TesteRedact');
      const fields = {
        authorization: `Bearer ${secret.bearer}`,
        cookie: `admin_session=${secret.session}`,
        'set-cookie': `admin_session=${secret.session}; HttpOnly`,
        'x-signature': secret.signature,
        password: secret.password,
        senha: secret.password,
        token: secret.bearer,
        accessToken: secret.bearer,
        access_token: secret.bearer,
        customer_email: secret.email,
        customerEmail: secret.email,
        customer_phone: secret.phone,
        customerPhone: secret.phone,
        email: secret.email,
        phone: secret.phone,
        payer: { email: secret.email, first_name: 'Caio' },
      };
      logger.log({ ...fields, nested: fields });
      logger.warn({ msg: `aviso para ${secret.email}`, payload: fields });
      logger.error(new Error(`falha com ${secret.email}`));

      expect(logs.lines.length).toBeGreaterThan(3);
      const raw = logs.raw();
      expect(raw).not.toMatch(/bearer-[0-9a-f-]{36}/);
      expect(raw).not.toMatch(/sessao[0-9a-f]{32}/);
      expect(raw).not.toMatch(/assinatura-[0-9a-f-]{36}/);
      expect(raw).not.toMatch(/teste-senha-/);
      expect(raw).not.toMatch(/sigiloso\.caio@example\.com/);
      expect(raw).not.toMatch(/5585988887777/);
      expect(raw).not.toMatch(/admin_session=/);
    });
  });

  describe('health', () => {
    it('200 não gera linha de requisição; 503 gera', async () => {
      await http().get('/api/health').expect(200);
      expect(logs.lines.filter((l) => pathOf(l) === '/api/health')).toHaveLength(0);

      const db = ctx.app.get<Database>(DB);
      jest.spyOn(db, 'execute').mockRejectedValueOnce(new Error('banco fora do ar'));
      const res = await http().get('/api/health').expect(503);

      const lines = logs.lines.filter((l) => pathOf(l) === '/api/health');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        level: 'error',
        res: { statusCode: 503 },
        correlationId: res.headers['x-request-id'],
      });
    });
  });

  describe('job de conciliação', () => {
    const reconcile = () =>
      runJob('payment-reconciliation', () => ctx.app.get(PaymentReconciliationService).reconcile());

    it('toda linha da rodada traz job e o mesmo runId, inclusive as da transição; rodada vazia não loga', async () => {
      const late = await orderWithPix();
      const onTime = await orderWithPix();
      // Aprovado depois do prazo: a transição registra um alerta (linha de outro serviço).
      await ctx.db
        .update(orders)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(orders.id, late.orderId));
      approve(late.paymentId);
      approve(onTime.paymentId);
      logs.clear();

      await reconcile();
      const round1 = [...logs.lines];
      expect(round1.length).toBeGreaterThanOrEqual(2);
      expect(new Set(round1.map((l) => l.context))).toEqual(
        new Set(['PaymentReconciliationService', 'PaymentTransitionService']),
      );
      for (const line of round1) expect(line.job).toBe('payment-reconciliation');
      const runIds = new Set(round1.map((l) => l.runId));
      expect(runIds.size).toBe(1);
      expect([...runIds][0]).toMatch(UUID);

      // Logo em seguida não há o que conferir: a rodada não loga nada.
      logs.clear();
      await reconcile();
      expect(logs.lines).toHaveLength(0);

      // Forçando nova conferência, a rodada seguinte tem outro runId.
      await ctx.db.update(payments).set({ lastCheckedAt: null });
      await reconcile();
      expect(logs.lines.length).toBeGreaterThan(0);
      for (const line of logs.lines) expect(line.job).toBe('payment-reconciliation');
      expect(new Set(logs.lines.map((l) => l.runId)).size).toBe(1);
      expect(logs.lines[0].runId).not.toBe([...runIds][0]);
    });
  });
});
