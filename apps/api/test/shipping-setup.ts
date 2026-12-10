import type { ShippingOptionDto } from '@otilc/shared';
import type { Database } from '../src/db/client';
import { shippingQuotes } from '../src/db/schema';
import { QUOTE_TTL_MS } from '../src/shipping/shipping.service';
import { cartHash } from '../src/shipping/shipping-rules';

/** Retirada grátis: com ela o total do pedido é o subtotal, como antes do frete (spec-044). */
export const PICKUP_OPTION: ShippingOptionDto = {
  id: 'pickup',
  method: 'pickup',
  serviceName: 'Retirada',
  carrierName: null,
  priceCents: 0,
  deliveryDays: 1,
  pickupAddress: 'Rua de Exemplo, 100, Centro, Cidade Exemplo (CE)',
};

/**
 * Grava uma cotação válida para o carrinho, como `POST /api/shipping/quotes` faria, e devolve o id.
 * Os testes de pedido que não são sobre frete usam a retirada para não mudar nenhum total.
 */
export async function insertQuote(
  db: Database,
  items: readonly { variantId: string; quantity: number }[],
  options: { cep?: string; options?: ShippingOptionDto[]; expiresAt?: Date } = {},
): Promise<string> {
  const [quote] = await db
    .insert(shippingQuotes)
    .values({
      cep: options.cep ?? '62010000',
      cartHash: cartHash(items),
      options: options.options ?? [PICKUP_OPTION],
      expiresAt: options.expiresAt ?? new Date(Date.now() + QUOTE_TTL_MS),
    })
    .returning({ id: shippingQuotes.id });
  return quote.id;
}

/** Corpo de `POST /api/orders` com a retirada de uma cotação gravada para os mesmos itens. */
export async function withShipping<T extends { items: { variantId: string; quantity: number }[] }>(
  db: Database,
  body: T,
): Promise<T & { shipping: { quoteId: string; optionId: 'pickup' } }> {
  return { ...body, shipping: { quoteId: await insertQuote(db, body.items), optionId: 'pickup' } };
}
