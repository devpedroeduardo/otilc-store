import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CARD_INSTALLMENTS_LIMIT,
  CARD_MAX_ATTEMPTS,
  cardChargeSchema,
  cardDeclineCodeSchema,
  cardErrorCodeSchema,
  cardErrorMessages,
  cardErrorResponseSchema,
  cardErrorStatus,
  cardPaymentRequestSchema,
  paymentChargeSchema,
  paymentMethodSchema,
  paymentOptionsSchema,
  pixErrorMessages,
} from './payments';

const request = {
  token: 'ff8080814c11e237014c1ff593b57b4d',
  paymentMethodId: 'master',
  paymentTypeId: 'credit_card',
  installments: 3,
  payer: { identification: { type: 'CPF', number: '12345678909' } },
  lastFourDigits: '6351',
  deviceId: 'armor.teste-device-id-ficticio',
};

const cardCharge = {
  method: 'credit_card',
  orderId: '3b241101-e2bb-4255-8caf-4136c566a962',
  orderStatus: 'PENDING_PAYMENT',
  status: 'REJECTED',
  amountCents: 25980,
  installments: 3,
  cardBrand: 'master',
  cardLastFour: '6351',
  declineCode: 'INSUFFICIENT_FUNDS',
  challengeUrl: null,
  expiresAt: '2026-10-28T15:30:00.000Z',
};

test('meio de pagamento é pix ou credit_card', () => {
  assert.deepEqual(paymentMethodSchema.options, ['pix', 'credit_card']);
  assert.equal(paymentMethodSchema.safeParse('debit_card').success, false);
});

test('corpo do cartão válido passa como veio', () => {
  assert.deepEqual(cardPaymentRequestSchema.parse(request), request);
  const { lastFourDigits: _l, deviceId: _d, ...minimal } = request;
  assert.equal(cardPaymentRequestSchema.safeParse(minimal).success, true);
});

test('corpo do cartão recusa valor, e-mail, status ou qualquer campo a mais', () => {
  for (const extra of [
    { amount: 1 },
    { amountCents: 1 },
    { transactionAmount: 1 },
    { email: 'ana@example.com' },
    { status: 'APPROVED' },
    { issuerId: '24' },
  ]) {
    assert.equal(
      cardPaymentRequestSchema.safeParse({ ...request, ...extra }).success,
      false,
      JSON.stringify(extra),
    );
  }
  assert.equal(
    cardPaymentRequestSchema.safeParse({
      ...request,
      payer: { ...request.payer, email: 'ana@example.com' },
    }).success,
    false,
  );
});

test('corpo do cartão aceita só crédito', () => {
  for (const paymentTypeId of ['debit_card', 'account_money', 'ticket']) {
    assert.equal(
      cardPaymentRequestSchema.safeParse({ ...request, paymentTypeId }).success,
      false,
      paymentTypeId,
    );
  }
});

test('parcelas entre 1 e 12, inteiras', () => {
  for (const installments of [1, 12]) {
    assert.equal(cardPaymentRequestSchema.safeParse({ ...request, installments }).success, true);
  }
  for (const installments of [0, -1, 13, 2.5, '3']) {
    assert.equal(
      cardPaymentRequestSchema.safeParse({ ...request, installments }).success,
      false,
      String(installments),
    );
  }
  assert.equal(CARD_INSTALLMENTS_LIMIT, 12);
});

test('documento do pagador: CPF com 11 dígitos ou CNPJ com 14', () => {
  const withId = (identification: unknown) => ({ ...request, payer: { identification } });
  assert.equal(
    cardPaymentRequestSchema.safeParse(withId({ type: 'CNPJ', number: '12345678000195' })).success,
    true,
  );
  for (const identification of [
    { type: 'CPF', number: '123.456.789-09' },
    { type: 'CPF', number: '1234567890' },
    { type: 'CNPJ', number: '12345678909' },
    { type: 'RG', number: '123456789' },
    { type: 'CPF' },
  ]) {
    assert.equal(
      cardPaymentRequestSchema.safeParse(withId(identification)).success,
      false,
      JSON.stringify(identification),
    );
  }
});

test('token, bandeira, últimos dígitos e device ID têm formato fechado', () => {
  for (const patch of [
    { token: '' },
    { token: 'curto' },
    { token: 'a'.repeat(65) },
    { token: 'ff8080814c11e237014c1ff5;DROP' },
    { paymentMethodId: 'Master' },
    { paymentMethodId: 'visa"' },
    { lastFourDigits: '123' },
    { lastFourDigits: 'abcd' },
    { deviceId: '' },
    { deviceId: 'a b' },
    { deviceId: 'x'.repeat(129) },
  ]) {
    assert.equal(
      cardPaymentRequestSchema.safeParse({ ...request, ...patch }).success,
      false,
      JSON.stringify(patch),
    );
  }
});

test('cobrança no cartão válida passa; motivo de recusa só dos códigos do contrato', () => {
  assert.deepEqual(cardChargeSchema.parse(cardCharge), cardCharge);
  assert.equal(cardChargeSchema.safeParse({ ...cardCharge, declineCode: null }).success, true);
  assert.equal(
    cardChargeSchema.safeParse({ ...cardCharge, declineCode: 'cc_rejected_insufficient_amount' })
      .success,
    false,
  );
  assert.equal(cardDeclineCodeSchema.options.length, 7);
});

test('cobrança no cartão: últimos dígitos podem faltar, mas nunca o número inteiro', () => {
  assert.equal(cardChargeSchema.safeParse({ ...cardCharge, cardLastFour: null }).success, true);
  assert.equal(
    cardChargeSchema.safeParse({ ...cardCharge, cardLastFour: '5031433215406351' }).success,
    false,
  );
});

test('URL do desafio 3DS só https do Mercado Pago', () => {
  for (const challengeUrl of [
    'https://www.mercadopago.com.br/auth/card/validation/pages/remedies/abc?display_mode=self_hosted',
    'https://www.mercadopago.com/auth/x',
  ]) {
    assert.equal(cardChargeSchema.safeParse({ ...cardCharge, challengeUrl }).success, true);
  }
  for (const challengeUrl of [
    'http://www.mercadopago.com.br/auth',
    'https://mercadopago.com.br.example.com/auth',
    'https://example.com/?mercadopago.com',
    'javascript:alert(1)',
  ]) {
    assert.equal(
      cardChargeSchema.safeParse({ ...cardCharge, challengeUrl }).success,
      false,
      challengeUrl,
    );
  }
});

test('cobrança mais recente separa Pix e cartão pelo método', () => {
  const pix = {
    method: 'pix',
    orderId: cardCharge.orderId,
    orderStatus: 'PENDING_PAYMENT',
    status: 'PENDING',
    amountCents: 25980,
    qrCode: '00020126580014br.gov.bcb.pix0136teste-copia-e-cola-ficticio',
    qrCodeBase64: 'iVBORw0KGgo=',
    expiresAt: '2026-10-28T15:30:00.000Z',
  };
  assert.equal(paymentChargeSchema.parse(pix).method, 'pix');
  assert.equal(paymentChargeSchema.parse(cardCharge).method, 'credit_card');
  assert.equal(paymentChargeSchema.safeParse({ ...pix, method: 'boleto' }).success, false);
  assert.equal(paymentChargeSchema.safeParse({ ...cardCharge, method: 'pix' }).success, false);
});

test('opções de pagamento: tentativas de 0 a 5 e parcelas de 1 a 12', () => {
  const options = {
    orderId: cardCharge.orderId,
    orderStatus: 'PENDING_PAYMENT',
    amountCents: 25980,
    expiresAt: '2026-10-28T15:30:00.000Z',
    pix: { enabled: true },
    card: { enabled: true, maxInstallments: 12, attemptsLeft: 5 },
  };
  assert.deepEqual(paymentOptionsSchema.parse(options), options);
  assert.equal(CARD_MAX_ATTEMPTS, 5);
  for (const card of [
    { enabled: true, maxInstallments: 0, attemptsLeft: 5 },
    { enabled: true, maxInstallments: 13, attemptsLeft: 5 },
    { enabled: true, maxInstallments: 12, attemptsLeft: 6 },
    { enabled: true, maxInstallments: 12, attemptsLeft: -1 },
  ]) {
    assert.equal(
      paymentOptionsSchema.safeParse({ ...options, card }).success,
      false,
      JSON.stringify(card),
    );
  }
});

test('todo código de erro do cartão tem status HTTP e mensagem em português', () => {
  assert.deepEqual(cardErrorStatus, {
    CARD_UNAVAILABLE: 503,
    ORDER_NOT_PAYABLE: 409,
    PAYMENT_IN_PROGRESS: 409,
    CARD_ATTEMPTS_EXCEEDED: 409,
    INSTALLMENTS_NOT_ALLOWED: 400,
  });
  for (const code of cardErrorCodeSchema.options) {
    assert.ok(cardErrorMessages[code].length > 10, code);
  }
  assert.match(cardErrorMessages.CARD_ATTEMPTS_EXCEEDED, /Pix/);
  // Mesmo texto nos dois meios para o mesmo motivo.
  assert.equal(cardErrorMessages.ORDER_NOT_PAYABLE, pixErrorMessages.ORDER_NOT_PAYABLE);
  assert.equal(cardErrorMessages.PAYMENT_IN_PROGRESS, pixErrorMessages.PAYMENT_IN_PROGRESS);
  const body = {
    statusCode: 409,
    code: 'CARD_ATTEMPTS_EXCEEDED',
    message: cardErrorMessages.CARD_ATTEMPTS_EXCEEDED,
  };
  assert.equal(cardErrorResponseSchema.parse(body).code, 'CARD_ATTEMPTS_EXCEEDED');
  assert.equal(cardErrorResponseSchema.safeParse({ ...body, code: 'OUTRO' }).success, false);
});
