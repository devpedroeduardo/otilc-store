import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkoutSchema } from './checkout';
import {
  cepSchema,
  checkoutShippingSchema,
  formatCep,
  formatDeliveryDays,
  shippingAddressSchema,
  shippingOptionIdSchema,
  shippingQuoteRequestSchema,
} from './shipping';

const quoteId = '7f1c2d4e-8a9b-4c3d-9e2f-1a2b3c4d5e6f';
const address = {
  cep: '62010-000',
  street: 'Rua de Exemplo',
  number: '100',
  district: 'Centro',
  city: 'Cidade Exemplo',
  state: 'CE',
};

test('CEP aceita com e sem hífen e sai só com dígitos', () => {
  assert.equal(cepSchema.parse('62010-000'), '62010000');
  assert.equal(cepSchema.parse(' 62010000 '), '62010000');
  for (const bad of ['6201-0000', '620100000', '62010-00', 'abcde-fgh', '', '62010 000']) {
    assert.equal(cepSchema.safeParse(bad).success, false, bad);
  }
});

test('formata CEP e prazo para exibição', () => {
  assert.equal(formatCep('62010000'), '62010-000');
  assert.equal(formatCep('123'), '123');
  assert.equal(formatDeliveryDays(1), 'até 1 dia útil');
  assert.equal(formatDeliveryDays(7), 'até 7 dias úteis');
});

test('id da opção: pickup, local ou carrier:<número>', () => {
  for (const ok of ['pickup', 'local', 'carrier:1', 'carrier:123456']) {
    assert.equal(shippingOptionIdSchema.safeParse(ok).success, true, ok);
  }
  for (const bad of ['carrier', 'carrier:', 'carrier:abc', 'carrier:1234567', 'PICKUP', 'frete']) {
    assert.equal(shippingOptionIdSchema.safeParse(bad).success, false, bad);
  }
});

test('endereço: UF válida, complemento opcional e CEP normalizado', () => {
  const parsed = shippingAddressSchema.parse({ ...address, complement: null });
  assert.equal(parsed.cep, '62010000');
  assert.equal(shippingAddressSchema.safeParse({ ...address, state: 'XX' }).success, false);
  assert.equal(shippingAddressSchema.safeParse({ ...address, number: '' }).success, false);
  assert.equal(shippingAddressSchema.safeParse({ ...address, street: undefined }).success, false);
});

test('cotação: CEP válido e itens como no checkout, sem preço', () => {
  const parsed = shippingQuoteRequestSchema.parse({
    cep: '62010-000',
    items: [{ variantId: 'a', quantity: 2, priceCents: 1 }],
  });
  assert.deepEqual(parsed, { cep: '62010000', items: [{ variantId: 'a', quantity: 2 }] });
  assert.equal(shippingQuoteRequestSchema.safeParse({ cep: '1', items: [] }).success, false);
  assert.equal(
    shippingQuoteRequestSchema.safeParse({
      cep: '62010000',
      items: [{ variantId: 'a', quantity: 11 }],
    }).success,
    false,
  );
});

test('checkout: endereço obrigatório fora da retirada', () => {
  const missing = checkoutShippingSchema.safeParse({ quoteId, optionId: 'carrier:1' });
  assert.equal(missing.success, false);
  assert.deepEqual(missing.error?.issues[0]?.path, ['address']);
  assert.equal(checkoutShippingSchema.safeParse({ quoteId, optionId: 'local' }).success, false);
  const ok = checkoutShippingSchema.parse({ quoteId, optionId: 'carrier:1', address });
  assert.equal(ok.address?.cep, '62010000');
});

test('checkout: na retirada o endereço é descartado', () => {
  assert.deepEqual(checkoutShippingSchema.parse({ quoteId, optionId: 'pickup', address }), {
    quoteId,
    optionId: 'pickup',
    address: null,
  });
});

test('checkout: frete obrigatório, cotação precisa ser UUID e preço do navegador some', () => {
  const customer = { name: 'Ana Souza', email: 'ana@example.com', phone: '+5585999990000' };
  const items = [{ variantId: 'a', quantity: 1 }];
  assert.equal(checkoutSchema.safeParse({ items, customer }).success, false);
  assert.equal(
    checkoutSchema.safeParse({ items, customer, shipping: { quoteId: 'x', optionId: 'pickup' } })
      .success,
    false,
  );
  const parsed = checkoutSchema.parse({
    items,
    customer,
    shipping: { quoteId, optionId: 'carrier:2', address, priceCents: 1, shippingCents: 1 },
  });
  assert.equal('priceCents' in parsed.shipping, false);
  assert.equal('shippingCents' in parsed.shipping, false);
});
