import type { ShippingOptionDto } from '@otilc/shared';
import { cartHash, cepInRanges, sortOptions } from './shipping-rules';

describe('cepInRanges', () => {
  const ranges = [
    { start: '62000000', end: '62099999' },
    { start: '62100000', end: '62100000' },
  ];
  it('inclui as pontas e recusa o que está fora', () => {
    expect(cepInRanges('62000000', ranges)).toBe(true);
    expect(cepInRanges('62099999', ranges)).toBe(true);
    expect(cepInRanges('62050123', ranges)).toBe(true);
    expect(cepInRanges('62100000', ranges)).toBe(true);
    expect(cepInRanges('61999999', ranges)).toBe(false);
    expect(cepInRanges('62100001', ranges)).toBe(false);
    expect(cepInRanges('62010000', [])).toBe(false);
  });
});

describe('cartHash', () => {
  const a = '11111111-1111-4111-8111-111111111111';
  const b = '22222222-2222-4222-8222-222222222222';
  it('não depende da ordem nem de linhas repetidas', () => {
    const hash = cartHash([
      { variantId: a, quantity: 1 },
      { variantId: b, quantity: 2 },
    ]);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      cartHash([
        { variantId: b, quantity: 1 },
        { variantId: a, quantity: 1 },
        { variantId: b, quantity: 1 },
      ]),
    ).toBe(hash);
  });

  it('muda com outra quantidade ou outra variação', () => {
    const base = cartHash([{ variantId: a, quantity: 1 }]);
    expect(cartHash([{ variantId: a, quantity: 2 }])).not.toBe(base);
    expect(cartHash([{ variantId: b, quantity: 1 }])).not.toBe(base);
    expect(
      cartHash([
        { variantId: a, quantity: 1 },
        { variantId: b, quantity: 1 },
      ]),
    ).not.toBe(base);
  });
});

describe('sortOptions', () => {
  const option = (id: string, priceCents: number, deliveryDays: number): ShippingOptionDto => ({
    id,
    method: 'carrier',
    serviceName: id,
    carrierName: null,
    priceCents,
    deliveryDays,
    pickupAddress: null,
  });
  it('menor preço primeiro; empate pelo prazo e depois pelo id', () => {
    const sorted = sortOptions([
      option('carrier:2', 5000, 3),
      option('local', 1000, 2),
      option('carrier:3', 1000, 1),
      option('pickup', 0, 1),
      option('carrier:1', 1000, 1),
    ]);
    expect(sorted.map((o) => o.id)).toEqual([
      'pickup',
      'carrier:1',
      'carrier:3',
      'local',
      'carrier:2',
    ]);
  });
});
