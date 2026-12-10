import { randomBytes } from 'node:crypto';
import {
  CarrierQuoteError,
  MelhorEnvioClient,
  parseCalculateResponse,
  type CarrierQuoteRequest,
} from './melhor-envio.client';

// Token gerado na hora: nenhum segredo real no teste.
const token = `teste-${randomBytes(16).toString('hex')}`;
const config = {
  token,
  apiUrl: 'https://sandbox.melhorenvio.example.test',
  userAgent: 'Loja Exemplo (frete@example.com)',
};
const request: CarrierQuoteRequest = {
  fromCep: '01001000',
  toCep: '62010000',
  services: [1, 2, 3],
  items: [
    {
      id: 'v1',
      weightGrams: 300,
      lengthCm: 30,
      widthCm: 25,
      heightCm: 4,
      unitPriceCents: 12990,
      quantity: 2,
    },
  ],
};

const pac = {
  id: 1,
  name: 'PAC',
  price: '37.79',
  custom_price: '40.00',
  delivery_time: 9,
  custom_delivery_time: 12,
  company: { id: 1, name: 'Correios', picture: 'https://example.test/c.png' },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('parseCalculateResponse', () => {
  it('usa custom_price e custom_delivery_time quando vêm, em centavos sem ponto flutuante', () => {
    expect(parseCalculateResponse([pac])).toEqual([
      {
        serviceId: 1,
        serviceName: 'PAC',
        carrierName: 'Correios',
        priceCents: 4000,
        deliveryDays: 12,
      },
    ]);
    expect(parseCalculateResponse([{ ...pac, custom_price: '0.10' }])[0].priceCents).toBe(10);
  });

  it('sem custom_* (ausente ou null), usa price e delivery_time', () => {
    const { custom_price: _p, custom_delivery_time: _d, ...plain } = pac;
    const sedex = { ...pac, id: 2, name: 'SEDEX', custom_price: null, custom_delivery_time: null };
    expect(parseCalculateResponse([plain, { ...sedex, price: '5' }])).toEqual([
      {
        serviceId: 1,
        serviceName: 'PAC',
        carrierName: 'Correios',
        priceCents: 3779,
        deliveryDays: 9,
      },
      {
        serviceId: 2,
        serviceName: 'SEDEX',
        carrierName: 'Correios',
        priceCents: 500,
        deliveryDays: 9,
      },
    ]);
    // Cada ajuste vale sozinho: só o preço ajustado mantém o prazo base, e vice-versa.
    expect(parseCalculateResponse([{ ...plain, custom_price: '41.5' }])[0]).toMatchObject({
      priceCents: 4150,
      deliveryDays: 9,
    });
    expect(parseCalculateResponse([{ ...plain, custom_delivery_time: 4 }])[0]).toMatchObject({
      priceCents: 3779,
      deliveryDays: 4,
    });
  });

  it('custom_* fora do formato descarta o serviço em vez de voltar ao valor sem ajuste', () => {
    for (const bad of [
      { custom_price: '0.00' },
      { custom_price: 'R$ 40' },
      { custom_price: 40 },
      { custom_delivery_time: -1 },
      { custom_delivery_time: '12' },
    ]) {
      expect(
        parseCalculateResponse([
          { ...pac, ...bad },
          { ...pac, id: 2 },
        ]),
      ).toHaveLength(1);
      expect(() => parseCalculateResponse([{ ...pac, ...bad }])).toThrow('resposta inválida');
    }
  });

  it('serviço com error some, sem invalidar a resposta', () => {
    const jadlog = {
      id: 3,
      name: '.Package',
      error: 'Serviço indisponível para o trecho.',
      company: { id: 2, name: 'Jadlog' },
    };
    expect(parseCalculateResponse([jadlog, pac]).map((q) => q.serviceId)).toEqual([1]);
    expect(parseCalculateResponse([jadlog])).toEqual([]);
    expect(parseCalculateResponse([])).toEqual([]);
  });

  it('serviço quebrado some se outro servir; se nenhum servir, a resposta é inválida', () => {
    const broken = { ...pac, id: 2, price: 'abc' };
    expect(parseCalculateResponse([broken, pac]).map((q) => q.serviceId)).toEqual([1]);
    for (const bad of [
      [broken],
      [{ ...pac, price: '0.00' }],
      [{ ...pac, price: 37.79 }],
      [{ ...pac, delivery_time: 2.5 }],
      [{ ...pac, company: undefined }],
    ]) {
      expect(() => parseCalculateResponse(bad)).toThrow(CarrierQuoteError);
    }
  });

  it('corpo que não é lista é inválido', () => {
    for (const body of [null, {}, 'x', { data: [pac] }]) {
      expect(() => parseCalculateResponse(body)).toThrow('resposta inválida');
    }
  });
});

describe('MelhorEnvioClient', () => {
  it('chama o cálculo com headers da documentação, kg, reais e a lista de serviços', async () => {
    const fetchFn = jest.fn<Promise<Response>, Parameters<typeof fetch>>(async () =>
      jsonResponse([pac]),
    );
    const client = new MelhorEnvioClient(config, fetchFn as unknown as typeof fetch);
    await expect(client.quote(request)).resolves.toHaveLength(1);

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://sandbox.melhorenvio.example.test/api/v2/me/shipment/calculate');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'Loja Exemplo (frete@example.com)',
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init?.body))).toEqual({
      from: { postal_code: '01001000' },
      to: { postal_code: '62010000' },
      products: [
        {
          id: 'v1',
          width: 25,
          height: 4,
          length: 30,
          weight: 0.3,
          insurance_value: 129.9,
          quantity: 2,
        },
      ],
      options: { receipt: false, own_hand: false },
      services: '1,2,3',
    });
  });

  it('status HTTP de erro, rede, tempo esgotado e corpo que não é JSON viram CarrierQuoteError sem o token', async () => {
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    });
    const cases: [() => Promise<Response>, string][] = [
      [async () => jsonResponse({ message: `token ${token} inválido` }, 401), 'HTTP 401'],
      [async () => jsonResponse({}, 503), 'HTTP 503'],
      [() => Promise.reject(new TypeError('fetch failed')), 'rede'],
      [() => Promise.reject(timeout), 'tempo esgotado'],
      [async () => new Response('<html>', { status: 200 }), 'resposta não é JSON'],
      [async () => jsonResponse({ error: 'x' }), 'resposta inválida'],
    ];
    for (const [impl, reason] of cases) {
      const client = new MelhorEnvioClient(config, jest.fn(impl) as unknown as typeof fetch);
      const err: unknown = await client.quote(request).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(CarrierQuoteError);
      expect((err as Error).message).toBe(reason);
      expect((err as Error).message).not.toContain(token);
    }
  });
});
