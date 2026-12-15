import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { cardIdempotencyKey, cardReference } from './card-attempt';
import { MercadoPagoClient, PixProviderError, toChargeStatus } from './mercadopago.client';

// Valores gerados na hora ou fictícios: nada real no teste.
const accessToken = `TEST-${randomBytes(16).toString('hex')}`;
const cardToken = randomBytes(16).toString('hex');
const cpf = '12345678909';
const email = 'ana@example.com';
const paymentId = '3b241101-e2bb-4255-8caf-4136c566a962';
const reference = cardReference(paymentId);
const mpOrderId = 'ORD01JP84C939T20S0P1DN382FQ6K';

/** Order do cartão como na doc da API de Orders, com dados fictícios. */
function cardOrder(status: string, statusDetail: string, extra: Record<string, unknown> = {}) {
  return {
    id: mpOrderId,
    type: 'online',
    processing_mode: 'automatic',
    external_reference: reference,
    total_amount: '259.80',
    total_paid_amount: status === 'processed' ? '259.80' : '0.00',
    country_code: 'BRA',
    status,
    status_detail: statusDetail,
    last_updated_date: '2026-10-28T12:00:00.000Z',
    transactions: {
      payments: [
        {
          id: 'PAY01JP84C939T20S0P1DN382FQ6M',
          amount: '259.80',
          status,
          status_detail: statusDetail,
          payment_method: {
            id: 'master',
            type: 'credit_card',
            // A resposta ecoa o token: ele não pode ir para o log nem para a loja.
            token: cardToken,
            installments: 3,
            ...extra,
          },
        },
      ],
    },
  };
}

const input = {
  reference,
  orderNumber: 42,
  amountCents: 25980,
  payerEmail: email,
  token: cardToken,
  paymentMethodId: 'master',
  installments: 3,
  identification: { type: 'CPF' as const, number: cpf },
  deviceId: 'armor.teste-device-ficticio',
  idempotencyKey: cardIdempotencyKey(paymentId),
};

function fakeFetch(response: () => Promise<Response> | Response) {
  return jest.fn(async (..._args: Parameters<typeof fetch>) => response());
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('MercadoPagoClient.createCardPayment (spec-045)', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('cria a order com o total do pedido em texto, o e-mail do pedido, o token e as parcelas', async () => {
    const fetchFn = fakeFetch(() => json(cardOrder('processed', 'accredited'), 201));
    const client = new MercadoPagoClient(accessToken, 'OTILC', fetchFn);

    const result = await client.createCardPayment(input);

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://api.mercadopago.com/v1/orders');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      'X-Idempotency-Key': `otilc-card-${paymentId}`,
      'X-meli-session-id': 'armor.teste-device-ficticio',
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      type: 'online',
      processing_mode: 'automatic',
      external_reference: reference,
      description: 'Pedido OTILC #42',
      total_amount: '259.80',
      payer: { email, identification: { type: 'CPF', number: cpf } },
      transactions: {
        payments: [
          {
            amount: '259.80',
            payment_method: {
              id: 'master',
              type: 'credit_card',
              token: cardToken,
              installments: 3,
            },
          },
        ],
      },
    });
    expect(result).toMatchObject({
      id: mpOrderId,
      status: 'processed',
      statusDetail: 'accredited',
      amountCents: 25980,
      paidAmountCents: 25980,
      currency: 'BRL',
      cardBrand: 'master',
      cardLastFour: null,
      challengeUrl: null,
    });
    expect(JSON.stringify(result)).not.toContain(cardToken);
  });

  it('sem device ID, não manda o header X-meli-session-id; nunca manda issuer_id', async () => {
    const fetchFn = fakeFetch(() => json(cardOrder('processed', 'accredited'), 201));
    const client = new MercadoPagoClient(accessToken, 'OTILC', fetchFn);

    await client.createCardPayment({ ...input, deviceId: null });

    const init = fetchFn.mock.calls[0][1];
    expect(init?.headers).not.toHaveProperty('X-meli-session-id');
    expect(String(init?.body)).not.toContain('issuer');
  });

  it('402 com a order em `data` devolve a order recusada, sem log de erro', async () => {
    const body = {
      errors: [{ code: 'failed', message: 'The following transactions failed', details: [] }],
      data: cardOrder('failed', 'insufficient_amount'),
    };
    const client = new MercadoPagoClient(
      accessToken,
      'OTILC',
      fakeFetch(() => json(body, 402)),
    );

    const result = await client.createCardPayment(input);

    expect(result).toMatchObject({ status: 'failed', statusDetail: 'insufficient_amount' });
    expect(toChargeStatus(result.status, result.statusDetail)).toBe('REJECTED');
    expect(warn).not.toHaveBeenCalled();
  });

  it('402 com a order na raiz também é lido', async () => {
    const order = cardOrder('failed', 'rejected_by_issuer');
    const client = new MercadoPagoClient(
      accessToken,
      'OTILC',
      fakeFetch(() => json(order, 402)),
    );

    await expect(client.createCardPayment(input)).resolves.toMatchObject({
      id: mpOrderId,
      statusDetail: 'rejected_by_issuer',
    });
  });

  it('402 sem order reconhecível é falha do provedor', async () => {
    const body = { errors: [{ code: 'failed', message: 'x' }] };
    const client = new MercadoPagoClient(
      accessToken,
      'OTILC',
      fakeFetch(() => json(body, 402)),
    );

    await expect(client.createCardPayment(input)).rejects.toThrow(PixProviderError);
  });

  it('resposta com transação que não é de cartão de crédito é falha do provedor', async () => {
    const order = cardOrder('processed', 'accredited', { type: 'debit_card' });
    const client = new MercadoPagoClient(
      accessToken,
      'OTILC',
      fakeFetch(() => json(order, 201)),
    );

    await expect(client.createCardPayment(input)).rejects.toThrow(
      'Resposta inesperada ao criar o cartão.',
    );
  });

  it('desafio 3DS: a URL só sai com action_required/pending_challenge e https do Mercado Pago', async () => {
    const url = 'https://www.mercadopago.com.br/auth/card/validation/pages/remedies/ficticio';
    const withUrl = (status: string, detail: string, u: string) =>
      new MercadoPagoClient(
        accessToken,
        'OTILC',
        fakeFetch(() => json(cardOrder(status, detail, { transaction_security: { url: u } }), 201)),
      );

    const challenged = await withUrl('action_required', 'pending_challenge', url).createCardPayment(
      input,
    );
    expect(challenged.challengeUrl).toBe(url);
    expect(toChargeStatus(challenged.status, challenged.statusDetail)).toBe('PENDING');

    const approved = await withUrl('processed', 'accredited', url).createCardPayment(input);
    expect(approved.challengeUrl).toBeNull();

    const foreign = await withUrl(
      'action_required',
      'pending_challenge',
      'https://mercadopago.com.br.example.com/x',
    ).createCardPayment(input);
    expect(foreign.challengeUrl).toBeNull();
  });

  it('últimos dígitos vêm de card.last_digits só com 4 dígitos', async () => {
    const order = cardOrder('processed', 'accredited');
    const withCard = (last: string) => ({
      ...order,
      transactions: {
        payments: [{ ...order.transactions.payments[0], card: { last_digits: last } }],
      },
    });
    const ok = new MercadoPagoClient(
      accessToken,
      'OTILC',
      fakeFetch(() => json(withCard('6351'))),
    );
    expect((await ok.createCardPayment(input)).cardLastFour).toBe('6351');
    const bad = new MercadoPagoClient(
      accessToken,
      'OTILC',
      fakeFetch(() => json(withCard('5031433215406351'))),
    );
    expect((await bad.createCardPayment(input)).cardLastFour).toBeNull();
  });

  it('erro do Mercado Pago vai para o log sem token do cartão, documento, e-mail nem access token', async () => {
    const body = {
      errors: [
        {
          code: 'invalid_token',
          message: `token ${cardToken} do pagador ${email} com CPF ${cpf} inválido`,
        },
      ],
    };
    const client = new MercadoPagoClient(
      accessToken,
      'OTILC',
      fakeFetch(() => json(body, 400)),
    );

    const err = await client.createCardPayment(input).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(PixProviderError);
    expect(String((err as Error).message)).not.toContain(cardToken);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('POST /v1/orders respondeu 400 (invalid_token)');
    for (const secret of [cardToken, cpf, email, accessToken]) expect(line).not.toContain(secret);
  });

  it('access token ecoado na mensagem ou no código do erro não vai para o log', async () => {
    const body = { errors: [{ code: accessToken, message: `credencial ${accessToken} inválida` }] };
    const client = new MercadoPagoClient(
      accessToken,
      'OTILC',
      fakeFetch(() => json(body, 401)),
    );

    const err = await client.createCardPayment(input).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(PixProviderError);
    expect(String((err as Error).message)).not.toContain(accessToken);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toBe(
      'Mercado Pago POST /v1/orders respondeu 401: credencial [credencial] inválida',
    );
  });

  it.each([400, 401, 403, 429])('%i na criação prova que não houve order', async (status) => {
    const client = new MercadoPagoClient(
      accessToken,
      'OTILC',
      fakeFetch(() => json({ errors: [{ code: 'recusado' }] }, status)),
    );
    await expect(client.createCardPayment(input)).rejects.toMatchObject({ noOrder: true });
  });

  it.each([
    ['402 sem order reconhecível', () => json({ errors: [{ code: 'failed' }] }, 402)],
    ['404', () => json({}, 404)],
    [
      '409 de idempotência',
      () => json({ errors: [{ code: 'idempotency_key_already_used' }] }, 409),
    ],
    ['500', () => json({}, 500)],
    ['201 fora do schema', () => json({ id: mpOrderId }, 201)],
    ['201 sem JSON', () => new Response('<html>', { status: 201 })],
    ['rede', () => Promise.reject(new Error('socket'))],
  ])('%s é falha incerta: a order pode existir', async (_name, response) => {
    const client = new MercadoPagoClient(accessToken, 'OTILC', fakeFetch(response));
    await expect(client.createCardPayment(input)).rejects.toMatchObject({
      name: 'PixProviderError',
      noOrder: false,
    });
  });

  it('in_review é PENDING, como processing', () => {
    expect(toChargeStatus('in_review', 'in_review')).toBe('PENDING');
    expect(toChargeStatus('processing', 'in_review')).toBe('PENDING');
    expect(toChargeStatus('canceled', 'expired')).toBe('CANCELLED');
  });
});

describe('MercadoPagoClient.findOrderId (spec-045)', () => {
  const since = new Date('2026-12-15T12:00:00.000Z');
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  const search = (response: () => Promise<Response> | Response) => {
    const fetchFn = fakeFetch(response);
    const client = new MercadoPagoClient(accessToken, 'OTILC', fetchFn);
    return { fetchFn, result: client.findOrderId(reference, since) };
  };

  it('busca pela referência, com o intervalo de datas que a API exige', async () => {
    const { fetchFn, result } = search(() =>
      json({ data: [cardOrder('processed', 'accredited')], paging: { total: '1' } }),
    );

    expect(await result).toBe(mpOrderId);

    const [url, init] = fetchFn.mock.calls[0];
    expect(init?.method).toBe('GET');
    const parsed = new URL(String(url));
    expect(parsed.origin + parsed.pathname).toBe('https://api.mercadopago.com/v1/orders');
    expect(parsed.searchParams.get('external_reference')).toBe(reference);
    // Cinco minutos de folga para trás, contra a diferença entre os relógios.
    expect(parsed.searchParams.get('begin_date')).toBe('2026-12-15T11:55:00.000Z');
    const end = new Date(parsed.searchParams.get('end_date') ?? '').getTime();
    expect(Math.abs(end - Date.now())).toBeLessThan(5_000);
  });

  it('lista vazia → null', async () => {
    expect(await search(() => json({ data: [] })).result).toBeNull();
  });

  it.each([
    [
      'order de outra referência (filtro ignorado)',
      () => json({ data: [{ ...cardOrder('processed', 'accredited'), external_reference: 'x' }] }),
    ],
    [
      'duas orders com a mesma referência',
      () =>
        json({
          data: [
            cardOrder('processed', 'accredited'),
            { ...cardOrder('failed', 'failed'), id: 'ORD01JP84C939T20S0P1DN382FQ6L' },
          ],
        }),
    ],
    ['corpo sem a lista', () => json({ results: [] })],
    ['500', () => json({}, 500)],
    ['rede', () => Promise.reject(new Error('socket'))],
  ])('%s → erro, nunca null', async (_name, response) => {
    await expect(search(response).result).rejects.toBeInstanceOf(PixProviderError);
  });
});
