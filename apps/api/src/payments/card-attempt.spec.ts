import { randomUUID } from 'node:crypto';
import {
  cardIdempotencyKey,
  cardReference,
  isOrderlessMarker,
  orderlessMarker,
  paymentIdFromMarker,
  paymentIdFromReference,
} from './card-attempt';
import { isOrderId } from './mercadopago.client';

describe('identidade da cobrança no cartão (spec-045)', () => {
  const paymentId = randomUUID();

  it('o marcador cabe na coluna, volta para a cobrança e nunca passa por id de order', () => {
    const marker = orderlessMarker(paymentId);
    expect(marker.length).toBeLessThanOrEqual(64);
    expect(isOrderlessMarker(marker)).toBe(true);
    expect(isOrderId(marker)).toBe(false);
    expect(paymentIdFromMarker(marker)).toBe(paymentId);
    expect(isOrderlessMarker('ORD01JP84C939T20S0P1DN382FQ6K')).toBe(false);
    expect(isOrderlessMarker('1234567890')).toBe(false);
  });

  it('a referência respeita o limite do Mercado Pago e aponta para uma cobrança só', () => {
    const reference = cardReference(paymentId);
    expect(reference).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(paymentIdFromReference(reference)).toBe(paymentId);
    expect(cardReference(randomUUID())).not.toBe(reference);
  });

  it('referência de Pix, vazia ou malformada não é de cartão', () => {
    for (const value of [paymentId, '', null, 'card-', 'card-123', `card-${paymentId}x`]) {
      expect(paymentIdFromReference(value)).toBeNull();
    }
  });

  it('a chave de idempotência muda a cada cobrança', () => {
    expect(cardIdempotencyKey(paymentId)).toBe(`otilc-card-${paymentId}`);
    expect(cardIdempotencyKey(randomUUID())).not.toBe(cardIdempotencyKey(paymentId));
  });
});
