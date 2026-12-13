import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { MercadoPagoClient, PixProviderError, toChargeStatus } from './mercadopago.client';

// Valores gerados na hora ou fictícios: nada real no teste.
const accessToken = `TEST-${randomBytes(16).toString('hex')}`;
const cardToken = randomBytes(16).toString('hex');
const cpf = '12345678909';
const email = 'ana@example.com';
const orderId = '3b241101-e2bb-4255-8caf-4136c566a962';
const mpOrderId = 'ORD01JP84C939T20S0P1DN382FQ6K';

/** Order do cartão como na doc da API de Orders, com dados fictícios. */
function cardOrder(status: string, statusDetail: string, extra: Record<string, unknown> = {}) {
  return {
    id: mpOrderId,
    type: 'online',
    processing_mode: 'automatic',
    external_reference: orderId,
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
  orderId,
  orderNumber: 42,
  amountCents: 25980,
  payerEmail: email,
  token: cardToken,
  paymentMethodId: 'master',
  installments: 3,
  identification: { type: 'CPF' as const, number: cpf },
  deviceId: 'armor.teste-device-ficticio',
  idempotencyKey: `otilc-card-${orderId}-1`,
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
      'X-Idempotency-Key': `otilc-card-${orderId}-1`,
      'X-meli-session-id': 'armor.teste-device-ficticio',
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      type: 'online',
      processing_mode: 'automatic',
      external_reference: orderId,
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

  it('in_review é PENDING, como processing', () => {
    expect(toChargeStatus('in_review', 'in_review')).toBe('PENDING');
    expect(toChargeStatus('processing', 'in_review')).toBe('PENDING');
    expect(toChargeStatus('canceled', 'expired')).toBe('CANCELLED');
  });
});
