import { createHash } from 'node:crypto';
import type { ShippingOptionDto } from '@otilc/shared';
import { lockOrder } from '../orders/lock-order';

/** CEP (8 dígitos) dentro de alguma faixa `inicio-fim` (inclusiva). Comparação de texto basta. */
export function cepInRanges(cep: string, ranges: readonly { start: string; end: string }[]) {
  return ranges.some((range) => cep >= range.start && cep <= range.end);
}

/**
 * Hash do carrinho: SHA-256 das linhas `variantId:quantidade`, somadas e ordenadas como na trava
 * do checkout. Cotação e pedido precisam do mesmo hash: senão alguém cota um carrinho leve e
 * compra um pesado.
 */
export function cartHash(items: readonly { variantId: string; quantity: number }[]): string {
  const lines = lockOrder(items).map((item) => `${item.variantId}:${item.quantity}`);
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

/** Menor preço primeiro; empate, menor prazo; depois o id, para a ordem ser estável. */
export function sortOptions(options: ShippingOptionDto[]): ShippingOptionDto[] {
  return [...options].sort(
    (a, b) =>
      a.priceCents - b.priceCents || a.deliveryDays - b.deliveryDays || a.id.localeCompare(b.id),
  );
}
