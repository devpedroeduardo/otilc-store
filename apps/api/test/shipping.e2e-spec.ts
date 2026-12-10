import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import request from 'supertest';
import { createDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { orders, products, shippingQuotes, variants } from '../src/db/schema';
import { MercadoPagoClient, PIX_PROVIDER } from '../src/payments/mercadopago.client';
import { ShippingService } from '../src/shipping/shipping.service';
import { captureLogs } from './log-capture';
import { mockMercadoPago, setupPixTestApp, type MercadoPagoMock } from './pix-setup';
import { resetData, teardownTestApp, TEST_DATABASE_URL, type TestContext } from './setup';
import { insertQuote, PICKUP_OPTION } from './shipping-setup';

// Token gerado na hora: nenhum segredo real no teste.
const TOKEN = `teste-${randomBytes(24).toString('hex')}`;
const ME_URL = 'https://melhorenvio.example.test';
const VIACEP_URL = 'https://viacep.example.test';
const PICKUP_ADDRESS = 'Rua de Exemplo, 100, Centro, Cidade Exemplo (CE)';
const LOCAL_CEP = '62010000';
const FAR_CEP = '01310100';

const SHIPPING_ENV = {
  MELHOR_ENVIO_TOKEN: TOKEN,
  MELHOR_ENVIO_API_URL: ME_URL,
  MELHOR_ENVIO_USER_AGENT: 'Loja Exemplo (frete@example.com)',
  SHIPPING_ORIGIN_CEP: '60000-000',
  SHIPPING_CARRIER_SERVICES: '1,2,3',
  SHIPPING_HANDLING_DAYS: '2',
  SHIPPING_PICKUP_ADDRESS: PICKUP_ADDRESS,
  SHIPPING_PICKUP_DAYS: '1',
  SHIPPING_LOCAL_CEP_RANGES: '62000000-62099999',
  SHIPPING_LOCAL_PRICE_CENTS: '1000',
  SHIPPING_LOCAL_DAYS: '2',
  VIACEP_API_URL: VIACEP_URL,
};

const customer = { name: 'Lia Moura', email: 'lia@example.com', phone: '+5585999990009' };
const address = {
  cep: '62010-000',
  street: 'Rua Fictícia',
  number: '42',
  complement: 'Casa B',
  district: 'Bairro Exemplo',
  city: 'Cidade Exemplo',
  state: 'CE',
};

/** Resposta padrão do Melhor Envio: PAC, SEDEX, Jadlog com erro e um serviço fora da lista. */
const ME_SERVICES = [
  {
    id: 1,
    name: 'PAC',
    price: '23.79',
    custom_price: '30.00',
    delivery_time: 7,
    custom_delivery_time: 8,
    company: { id: 1, name: 'Correios' },
  },
  {
    id: 2,
    name: 'SEDEX',
    price: '45.10',
    delivery_time: 3,
    company: { id: 1, name: 'Correios' },
  },
  { id: 3, name: '.Package', error: 'Serviço indisponível para o trecho.', company: { id: 2 } },
  { id: 17, name: 'Mini Envios', price: '9.99', delivery_time: 9, company: { name: 'Correios' } },
];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

describe('Frete por CEP (integração, Melhor Envio e ViaCEP simulados)', () => {
  let ctx: TestContext;
  let mp: MercadoPagoMock;
  const logs = captureLogs();
  const calls: FetchCall[] = [];
  let meReply: () => Promise<Response>;
  let viaCepReply: (cep: string) => Promise<Response>;

  beforeAll(async () => {
    // Antes de montar a API: os clients guardam a referência do fetch ao serem criados. O supertest
    // não usa fetch, então só as chamadas da API aos provedores passam por aqui.
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === `${ME_URL}/api/v2/me/shipment/calculate`) return meReply();
      const cep = /^https:\/\/viacep\.example\.test\/ws\/(\d{8})\/json\/$/.exec(url)?.[1];
      if (cep) return viaCepReply(cep);
      throw new Error(`fetch inesperado: ${url}`);
    });
    ctx = await setupPixTestApp(SHIPPING_ENV, { logStream: logs.stream });
    mp = mockMercadoPago(ctx.app.get<MercadoPagoClient>(PIX_PROVIDER));
  });
  beforeEach(async () => {
    await resetData(ctx.db);
    calls.length = 0;
    logs.clear();
    meReply = async () => json(ME_SERVICES);
    viaCepReply = async () => json({ erro: 'true' });
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await teardownTestApp(ctx);
  });

  const http = () => request(ctx.app.getHttpServer());
  let ipCounter = 0;
  const nextIp = () => `10.44.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

  async function variantWithStock(slug: string, stock: number) {
    const product = await ctx.db.query.products.findFirst({
      where: eq(products.slug, slug),
      with: { variants: true },
    });
    const v = product!.variants[0];
    await ctx.db.update(variants).set({ stock, reserved: 0 }).where(eq(variants.id, v.id));
    return { id: v.id, price: product!.priceCents };
  }

  const quote = (cep: string, items: { variantId: string; quantity: number }[]) =>
    http().post('/api/shipping/quotes').set('X-Forwarded-For', nextIp()).send({ cep, items });

  const order = (body: object) =>
    http().post('/api/orders').set('X-Forwarded-For', nextIp()).send(body);

  async function reservedOf(variantId: string): Promise<number> {
    const [v] = await ctx.db.select().from(variants).where(eq(variants.id, variantId));
    return v.reserved;
  }

  async function orderCount(): Promise<number> {
    const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(orders);
    return n;
  }

  describe('POST /api/shipping/quotes', () => {
    it('CEP na faixa local: retirada, entrega local e transportadoras permitidas, por preço, com preparo somado', async () => {
      const v = await variantWithStock('05-camiseta-preta', 3);
      const res = await quote('62010-000', [{ variantId: v.id, quantity: 2 }]).expect(201);

      expect(res.body).toEqual({
        quoteId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        cep: LOCAL_CEP,
        expiresAt: expect.any(String),
        carrierQuoteFailed: false,
        options: [
          { ...PICKUP_OPTION, pickupAddress: PICKUP_ADDRESS },
          {
            id: 'local',
            method: 'local',
            serviceName: 'Entrega local',
            carrierName: null,
            priceCents: 1000,
            deliveryDays: 2,
            pickupAddress: null,
          },
          {
            id: 'carrier:1',
            method: 'carrier',
            serviceName: 'PAC',
            carrierName: 'Correios',
            priceCents: 3000,
            deliveryDays: 10,
            pickupAddress: null,
          },
          {
            id: 'carrier:2',
            method: 'carrier',
            serviceName: 'SEDEX',
            carrierName: 'Correios',
            priceCents: 4510,
            deliveryDays: 5,
            pickupAddress: null,
          },
        ],
      });
      const expiresIn = new Date(res.body.expiresAt).getTime() - Date.now();
      expect(expiresIn).toBeGreaterThan(29 * 60_000);
      expect(expiresIn).toBeLessThanOrEqual(30 * 60_000);

      const [row] = await ctx.db
        .select()
        .from(shippingQuotes)
        .where(eq(shippingQuotes.id, res.body.quoteId));
      expect(row).toMatchObject({ cep: LOCAL_CEP, carrierQuoteFailed: false });
      expect(row.options).toEqual(res.body.options);
    });

    it('manda ao Melhor Envio o peso, as medidas e o preço do banco, com os headers da documentação', async () => {
      const v = await variantWithStock('05-camiseta-preta', 3);
      await quote(FAR_CEP, [{ variantId: v.id, quantity: 2 }]).expect(201);

      const call = calls.find((c) => c.url.startsWith(ME_URL))!;
      expect(call.init?.headers).toMatchObject({
        Authorization: `Bearer ${TOKEN}`,
        'User-Agent': 'Loja Exemplo (frete@example.com)',
        Accept: 'application/json',
      });
      expect(JSON.parse(String(call.init?.body))).toEqual({
        from: { postal_code: '60000000' },
        to: { postal_code: FAR_CEP },
        // Camisetas na seed: 300 g, 30 × 25 × 4 cm.
        products: [
          {
            id: v.id,
            width: 25,
            height: 4,
            length: 30,
            weight: 0.3,
            insurance_value: v.price / 100,
            quantity: 2,
          },
        ],
        options: { receipt: false, own_hand: false },
        services: '1,2,3',
      });
    });

    it('CEP fora da faixa: sem entrega local; retirada continua', async () => {
      const v = await variantWithStock('05-camiseta-preta', 3);
      const res = await quote(FAR_CEP, [{ variantId: v.id, quantity: 1 }]).expect(201);
      expect(res.body.options.map((o: { id: string }) => o.id)).toEqual([
        'pickup',
        'carrier:1',
        'carrier:2',
      ]);
    });

    it('400 para CEP inválido ou carrinho vazio; 422 para variação inexistente ou produto inativo', async () => {
      const v = await variantWithStock('05-camiseta-preta', 3);
      for (const cep of ['6201', '62010-0000', 'abcdefgh']) {
        const res = await quote(cep, [{ variantId: v.id, quantity: 1 }]).expect(400);
        expect(res.body.errors).toEqual([{ field: 'cep', message: 'CEP inválido.' }]);
      }
      await quote(LOCAL_CEP, []).expect(400);
      await quote(LOCAL_CEP, [
        { variantId: '00000000-0000-4000-8000-000000000000', quantity: 1 },
      ]).expect(422);
      await ctx.db
        .update(products)
        .set({ status: 'DRAFT' })
        .where(eq(products.slug, '05-camiseta-preta'));
      await quote(LOCAL_CEP, [{ variantId: v.id, quantity: 1 }]).expect(422);
      expect(calls).toHaveLength(0);
      const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(shippingQuotes);
      expect(n).toBe(0);
    });

    it.each<[string, () => Promise<Response>, string]>([
      ['5xx', async () => json({ message: 'erro' }, 503), 'HTTP 503'],
      ['401 (token recusado)', async () => json({ message: TOKEN }, 401), 'HTTP 401'],
      [
        'tempo esgotado',
        () => Promise.reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })),
        'tempo esgotado',
      ],
      ['rede', () => Promise.reject(new TypeError('fetch failed')), 'rede'],
      ['resposta que não é lista', async () => json({ data: ME_SERVICES }), 'resposta inválida'],
      ['resposta que não é JSON', async () => new Response('<html>'), 'resposta não é JSON'],
    ])(
      'provedor com %s: só as opções locais, indicador de falha e log com o motivo, sem token',
      async (_, reply, reason) => {
        meReply = reply;
        const v = await variantWithStock('05-camiseta-preta', 3);
        const res = await quote(LOCAL_CEP, [{ variantId: v.id, quantity: 1 }]).expect(201);

        expect(res.body.carrierQuoteFailed).toBe(true);
        expect(res.body.options.map((o: { id: string }) => o.id)).toEqual(['pickup', 'local']);
        const warning = logs.lines.find((l) =>
          String(l.msg).startsWith('Cotação do Melhor Envio falhou'),
        );
        expect(warning?.msg).toBe(
          `Cotação do Melhor Envio falhou para o CEP ${LOCAL_CEP}: ${reason}.`,
        );
        expect(logs.raw()).not.toContain(TOKEN);
      },
    );

    it('limite de 20 cotações por minuto por IP', async () => {
      const v = await variantWithStock('05-camiseta-preta', 3);
      const ip = '10.45.0.1';
      const send = () =>
        http()
          .post('/api/shipping/quotes')
          .set('X-Forwarded-For', ip)
          .send({ cep: LOCAL_CEP, items: [{ variantId: v.id, quantity: 1 }] });
      for (let i = 0; i < 20; i++) await send().expect(201);
      await send().expect(429);
    });
  });

  describe('POST /api/orders com frete', () => {
    async function quoted(cep = LOCAL_CEP, quantity = 1) {
      const v = await variantWithStock('05-camiseta-preta', 3);
      const items = [{ variantId: v.id, quantity }];
      const res = await quote(cep, items).expect(201);
      return { v, items, quoteId: res.body.quoteId as string };
    }

    it('transportadora: total = subtotal + frete, serviço e endereço copiados; o Pix cobra o total', async () => {
      const { v, items, quoteId } = await quoted(LOCAL_CEP, 2);
      const before = calls.length;
      const res = await order({
        items,
        customer,
        shipping: { quoteId, optionId: 'carrier:1', address },
      }).expect(201);
      // Criar o pedido não chama nenhum serviço externo.
      expect(calls).toHaveLength(before);

      expect(res.body).toMatchObject({
        status: 'PENDING_PAYMENT',
        subtotalCents: v.price * 2,
        shippingCents: 3000,
        totalCents: v.price * 2 + 3000,
        shipping: {
          method: 'carrier',
          serviceName: 'PAC',
          carrierName: 'Correios',
          deliveryDays: 10,
          pickupAddress: null,
        },
      });
      // A rota pública não devolve o endereço de entrega.
      expect(res.body.shipping).not.toHaveProperty('address');
      expect(JSON.stringify(res.body)).not.toContain(address.street);

      const [row] = await ctx.db.select().from(orders).where(eq(orders.id, res.body.id));
      expect(row).toMatchObject({
        subtotalCents: v.price * 2,
        shippingCents: 3000,
        totalCents: v.price * 2 + 3000,
        shippingMethod: 'carrier',
        shippingService: 'PAC',
        shippingCarrier: 'Correios',
        shippingDays: 10,
        shippingPickupAddress: null,
        shipCep: LOCAL_CEP,
        shipStreet: address.street,
        shipNumber: address.number,
        shipComplement: address.complement,
        shipDistrict: address.district,
        shipCity: address.city,
        shipState: 'CE',
      });
      expect(await reservedOf(v.id)).toBe(2);

      const got = await http()
        .get(`/api/orders/${res.body.id}`)
        .set('X-Forwarded-For', nextIp())
        .expect(200);
      expect(got.body).toMatchObject({
        subtotalCents: v.price * 2,
        shippingCents: 3000,
        totalCents: v.price * 2 + 3000,
        shipping: res.body.shipping,
      });

      await http()
        .post(`/api/orders/${res.body.id}/pix`)
        .set('X-Forwarded-For', nextIp())
        .expect(201);
      expect(mp.createSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ orderId: res.body.id, amountCents: v.price * 2 + 3000 }),
      );
    });

    it('preço, frete ou total vindos do navegador são ignorados', async () => {
      const { v, items, quoteId } = await quoted();
      const res = await order({
        items: items.map((i) => ({ ...i, priceCents: 1 })),
        customer,
        shipping: { quoteId, optionId: 'carrier:2', address, priceCents: 1, shippingCents: 1 },
        shippingCents: 1,
        totalCents: 1,
      }).expect(201);
      expect(res.body).toMatchObject({
        subtotalCents: v.price,
        shippingCents: 4510,
        totalCents: v.price + 4510,
      });
    });

    it('retirada: frete zero, endereço da loja e nenhum endereço de entrega, mesmo se enviado', async () => {
      const { v, items, quoteId } = await quoted(FAR_CEP);
      const res = await order({
        items,
        customer,
        shipping: { quoteId, optionId: 'pickup', address: { ...address, cep: '99999-999' } },
      }).expect(201);
      expect(res.body).toMatchObject({
        subtotalCents: v.price,
        shippingCents: 0,
        totalCents: v.price,
        shipping: {
          method: 'pickup',
          serviceName: 'Retirada',
          carrierName: null,
          deliveryDays: 1,
          pickupAddress: PICKUP_ADDRESS,
        },
      });
      const [row] = await ctx.db.select().from(orders).where(eq(orders.id, res.body.id));
      expect(row).toMatchObject({ shipCep: null, shipStreet: null, shippingMethod: 'pickup' });
    });

    it('entrega local: preço e prazo da env', async () => {
      const { v, items, quoteId } = await quoted(LOCAL_CEP);
      const res = await order({
        items,
        customer,
        shipping: { quoteId, optionId: 'local', address },
      }).expect(201);
      expect(res.body).toMatchObject({
        shippingCents: 1000,
        totalCents: v.price + 1000,
        shipping: { method: 'local', serviceName: 'Entrega local', deliveryDays: 2 },
      });
    });

    it.each<[string, (q: Awaited<ReturnType<typeof quoted>>) => Promise<object>, string]>([
      [
        'cotação vencida',
        async ({ items, quoteId }) => {
          await ctx.db
            .update(shippingQuotes)
            .set({ expiresAt: new Date(Date.now() - 1000) })
            .where(eq(shippingQuotes.id, quoteId));
          return { items, customer, shipping: { quoteId, optionId: 'pickup' } };
        },
        'SHIPPING_QUOTE_EXPIRED',
      ],
      [
        'cotação inexistente',
        async ({ items }) => ({
          items,
          customer,
          shipping: { quoteId: '00000000-0000-4000-8000-000000000000', optionId: 'pickup' },
        }),
        'SHIPPING_QUOTE_EXPIRED',
      ],
      [
        'carrinho mais pesado que o cotado',
        async ({ items, quoteId }) => ({
          items: items.map((i) => ({ ...i, quantity: 2 })),
          customer,
          shipping: { quoteId, optionId: 'carrier:1', address },
        }),
        'SHIPPING_QUOTE_MISMATCH',
      ],
      [
        'outra variação no carrinho',
        async ({ items, quoteId }) => {
          const other = await variantWithStock('07-camiseta-branca', 3);
          return {
            items: [...items, { variantId: other.id, quantity: 1 }],
            customer,
            shipping: { quoteId, optionId: 'carrier:1', address },
          };
        },
        'SHIPPING_QUOTE_MISMATCH',
      ],
      [
        'CEP do endereço diferente do cotado',
        async ({ items, quoteId }) => ({
          items,
          customer,
          shipping: { quoteId, optionId: 'carrier:1', address: { ...address, cep: FAR_CEP } },
        }),
        'SHIPPING_QUOTE_MISMATCH',
      ],
      [
        'serviço que não estava na cotação',
        async ({ items, quoteId }) => ({
          items,
          customer,
          shipping: { quoteId, optionId: 'carrier:3', address },
        }),
        'SHIPPING_OPTION_UNAVAILABLE',
      ],
    ])('%s → 409 com código, sem pedido e sem estoque reservado', async (_, build, code) => {
      const q = await quoted();
      const res = await order(await build(q)).expect(409);
      expect(res.body).toMatchObject({ statusCode: 409, code });
      expect(await reservedOf(q.v.id)).toBe(0);
      expect(await orderCount()).toBe(0);
    });

    it('entrega local cotada fora da faixa não existe na cotação → 409', async () => {
      const { v, items, quoteId } = await quoted(FAR_CEP);
      const res = await order({
        items,
        customer,
        shipping: { quoteId, optionId: 'local', address: { ...address, cep: FAR_CEP } },
      }).expect(409);
      expect(res.body.code).toBe('SHIPPING_OPTION_UNAVAILABLE');
      expect(await reservedOf(v.id)).toBe(0);
    });

    it('400 para opção malformada, cotação que não é UUID, frete ausente ou entrega sem endereço', async () => {
      const { v, items, quoteId } = await quoted();
      for (const shipping of [
        { quoteId, optionId: 'carrier:abc', address },
        { quoteId: 'x', optionId: 'pickup' },
        { quoteId, optionId: 'carrier:1' },
        undefined,
      ]) {
        await order({ items, customer, shipping }).expect(400);
      }
      expect(await reservedOf(v.id)).toBe(0);
      expect(await orderCount()).toBe(0);
    });

    it('a mesma cotação serve para tentar de novo depois de falta de estoque', async () => {
      const { v, items, quoteId } = await quoted();
      await ctx.db.update(variants).set({ stock: 0 }).where(eq(variants.id, v.id));
      const body = { items, customer, shipping: { quoteId, optionId: 'pickup' } };
      await order(body).expect(409);
      await ctx.db.update(variants).set({ stock: 1 }).where(eq(variants.id, v.id));
      await order(body).expect(201);
    });

    it('pedido gravado pela versão anterior da API (sem subtotal) aparece com subtotal = total e sem frete', async () => {
      const { rows } = await ctx.db.execute<{ id: string }>(sql`
        INSERT INTO orders (customer_name, customer_email, customer_phone, total_cents, expires_at)
        VALUES (${customer.name}, ${customer.email}, ${customer.phone}, 12345, now() + interval '30 minutes')
        RETURNING id
      `);
      const res = await http()
        .get(`/api/orders/${rows[0].id}`)
        .set('X-Forwarded-For', nextIp())
        .expect(200);
      expect(res.body).toMatchObject({
        subtotalCents: 12345,
        shippingCents: 0,
        totalCents: 12345,
        shipping: null,
      });
    });
  });

  describe('CHECK do pedido', () => {
    const base = sql`${customer.name}, ${customer.email}, ${customer.phone}`;
    it.each<[string, ReturnType<typeof sql>]>([
      [
        'total diferente de subtotal + frete',
        sql`INSERT INTO orders (customer_name, customer_email, customer_phone, subtotal_cents, shipping_cents, total_cents, expires_at)
            VALUES (${base}, 1000, 500, 1000, now())`,
      ],
      [
        'frete negativo',
        sql`INSERT INTO orders (customer_name, customer_email, customer_phone, subtotal_cents, shipping_cents, total_cents, expires_at)
            VALUES (${base}, 1500, -500, 1000, now())`,
      ],
      [
        'frete sem subtotal',
        sql`INSERT INTO orders (customer_name, customer_email, customer_phone, shipping_cents, total_cents, expires_at)
            VALUES (${base}, 500, 1000, now())`,
      ],
      [
        'transportadora sem endereço',
        sql`INSERT INTO orders (customer_name, customer_email, customer_phone, subtotal_cents, shipping_cents, total_cents,
              shipping_method, shipping_service, shipping_days, expires_at)
            VALUES (${base}, 1000, 0, 1000, 'carrier', 'PAC', 9, now())`,
      ],
      [
        'método sem prazo',
        sql`INSERT INTO orders (customer_name, customer_email, customer_phone, subtotal_cents, shipping_cents, total_cents,
              shipping_method, shipping_service, shipping_pickup_address, expires_at)
            VALUES (${base}, 1000, 0, 1000, 'pickup', 'Retirada', 'Rua X', now())`,
      ],
      [
        'retirada sem endereço da loja',
        sql`INSERT INTO orders (customer_name, customer_email, customer_phone, subtotal_cents, shipping_cents, total_cents,
              shipping_method, shipping_service, shipping_days, expires_at)
            VALUES (${base}, 1000, 0, 1000, 'pickup', 'Retirada', 1, now())`,
      ],
    ])('o banco recusa: %s', async (_, insert) => {
      await expect(ctx.db.execute(insert)).rejects.toThrow();
    });
  });

  describe('GET /api/shipping/cep/:cep', () => {
    const lookup = (cep: string) =>
      http().get(`/api/shipping/cep/${cep}`).set('X-Forwarded-For', nextIp());

    it('CEP encontrado: rua, bairro, cidade e UF', async () => {
      viaCepReply = async () =>
        json({
          cep: '62010-000',
          logradouro: 'Rua Fictícia',
          complemento: '',
          bairro: 'Bairro Exemplo',
          localidade: 'Cidade Exemplo',
          uf: 'CE',
        });
      const res = await lookup('62010-000').expect(200);
      expect(res.body).toEqual({
        cep: LOCAL_CEP,
        found: true,
        street: 'Rua Fictícia',
        district: 'Bairro Exemplo',
        city: 'Cidade Exemplo',
        state: 'CE',
      });
      expect(calls.map((c) => c.url)).toEqual([`${VIACEP_URL}/ws/${LOCAL_CEP}/json/`]);
    });

    it.each<[string, () => Promise<Response>]>([
      ['CEP inexistente', async () => json({ erro: true })],
      ['ViaCEP com 500', async () => json({}, 500)],
      [
        'tempo esgotado',
        () => Promise.reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })),
      ],
      ['resposta inválida', async () => json(['x'])],
    ])('%s: found false e o cliente digita', async (_, reply) => {
      viaCepReply = reply;
      const res = await lookup(LOCAL_CEP).expect(200);
      expect(res.body).toEqual({
        cep: LOCAL_CEP,
        found: false,
        street: null,
        district: null,
        city: null,
        state: null,
      });
    });

    it('CEP mal formado é 400 sem chamar o ViaCEP', async () => {
      await lookup('6201').expect(400);
      await lookup('abcdefgh').expect(400);
      expect(calls).toHaveLength(0);
    });
  });

  it('limpeza: apaga só as cotações vencidas há mais de um dia', async () => {
    const day = 24 * 60 * 60_000;
    const old = await insertQuote(ctx.db, [], { expiresAt: new Date(Date.now() - day - 60_000) });
    const recent = await insertQuote(ctx.db, [], { expiresAt: new Date(Date.now() - 60_000) });
    expect(await ctx.app.get(ShippingService).deleteExpired()).toBe(1);
    const left = await ctx.db.select({ id: shippingQuotes.id }).from(shippingQuotes);
    expect(left.map((q) => q.id)).toEqual([recent]);
    expect(left.map((q) => q.id)).not.toContain(old);
  });
});

describe('Frete sem MELHOR_ENVIO_TOKEN', () => {
  let app: INestApplication;
  let ctx: TestContext;
  let fetchSpy: jest.SpyInstance;
  beforeAll(async () => {
    fetchSpy = jest.spyOn(globalThis, 'fetch');
    const { MELHOR_ENVIO_TOKEN: _token, ...withoutToken } = SHIPPING_ENV;
    ctx = await setupPixTestApp(withoutToken);
    app = ctx.app;
  });
  afterAll(async () => {
    fetchSpy.mockRestore();
    await teardownTestApp(ctx);
  });

  it('a API sobe e a cotação traz só as opções locais, sem chamar a rede', async () => {
    await resetData(ctx.db);
    const product = await ctx.db.query.products.findFirst({
      where: eq(products.slug, '05-camiseta-preta'),
      with: { variants: true },
    });
    const res = await request(app.getHttpServer())
      .post('/api/shipping/quotes')
      .set('X-Forwarded-For', '10.46.0.1')
      .send({ cep: LOCAL_CEP, items: [{ variantId: product!.variants[0].id, quantity: 1 }] })
      .expect(201);
    expect(res.body.carrierQuoteFailed).toBe(false);
    expect(res.body.options.map((o: { id: string }) => o.id)).toEqual(['pickup', 'local']);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('migração 0009 (frete por CEP)', () => {
  const SCRATCH_DB = 'otilc_test_migration_0009';
  const scratchUrl = () => {
    const url = new URL(TEST_DATABASE_URL);
    url.pathname = `/${SCRATCH_DB}`;
    return url.toString();
  };
  const drizzleDir = path.join(__dirname, '..', 'drizzle');

  /** Pasta de migrações só até a `last`: o banco como estava antes da spec-044. */
  function migrationsUpTo(last: number): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'otilc-mig-'));
    cpSync(drizzleDir, dir, { recursive: true });
    const journalPath = path.join(dir, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { idx: number; tag: string }[];
    };
    for (const e of journal.entries.filter((entry) => entry.idx > last)) {
      rmSync(path.join(dir, `${e.tag}.sql`));
      rmSync(path.join(dir, 'meta', `${e.tag.slice(0, 4)}_snapshot.json`));
    }
    journal.entries = journal.entries.filter((e) => e.idx <= last);
    writeFileSync(journalPath, JSON.stringify(journal));
    return dir;
  }

  async function withScratch(fn: (db: ReturnType<typeof createDatabase>['db']) => Promise<void>) {
    const admin = createDatabase(TEST_DATABASE_URL);
    try {
      await admin.db.execute(sql`DROP DATABASE IF EXISTS ${sql.identifier(SCRATCH_DB)}`);
      await admin.db.execute(sql`CREATE DATABASE ${sql.identifier(SCRATCH_DB)}`);
    } finally {
      await admin.pool.end();
    }
    const { db, pool } = createDatabase(scratchUrl());
    try {
      await fn(db);
    } finally {
      await pool.end();
    }
  }

  afterAll(async () => {
    const { db, pool } = createDatabase(TEST_DATABASE_URL);
    try {
      await db.execute(sql`DROP DATABASE IF EXISTS ${sql.identifier(SCRATCH_DB)}`);
    } finally {
      await pool.end();
    }
  });

  it('pedidos e produtos de antes ficam com subtotal = total, frete 0, método nulo e medidas padrão', async () => {
    await withScratch(async (db) => {
      await migrate(db, { migrationsFolder: migrationsUpTo(8) });
      // Em SQL: o insert do Drizzle citaria as colunas que a 0009 ainda vai criar.
      await db.execute(sql`INSERT INTO categories (slug, name) VALUES ('camisetas', 'Camisetas')`);
      await db.execute(sql`
        INSERT INTO products (slug, name, price_cents, category_id)
        SELECT 'camiseta', 'Camiseta', 9990, id FROM categories WHERE slug = 'camisetas'
      `);
      const { rows } = await db.execute<{ id: string }>(sql`
        INSERT INTO orders (customer_name, customer_email, customer_phone, total_cents, expires_at)
        VALUES ('Lia', 'lia@example.com', '+5585999990009', 25980, now())
        RETURNING id
      `);

      await runMigrations(scratchUrl());

      const [old] = await db.select().from(orders).where(eq(orders.id, rows[0].id));
      expect(old).toMatchObject({
        totalCents: 25980,
        subtotalCents: 25980,
        shippingCents: 0,
        shippingMethod: null,
        shipCep: null,
      });
      const [product] = await db.select().from(products);
      expect(product).toMatchObject({ weightGrams: 300, lengthCm: 30, widthCm: 25, heightCm: 4 });

      // Expand: a versão anterior da API (sem as colunas novas) continua gravando pedidos.
      await db.execute(sql`
        INSERT INTO orders (customer_name, customer_email, customer_phone, total_cents, expires_at)
        VALUES ('Lia', 'lia@example.com', '+5585999990009', 1000, now())
      `);
      await db.execute(sql`
        INSERT INTO products (slug, name, price_cents, category_id)
        SELECT 'bone', 'Boné', 5000, id FROM categories WHERE slug = 'camisetas'
      `);
      const { rows: rls } = await db.execute<{ relrowsecurity: boolean }>(
        sql`SELECT relrowsecurity FROM pg_class WHERE relname = 'shipping_quotes'`,
      );
      expect(rls).toEqual([{ relrowsecurity: true }]);
    });
  });
});
