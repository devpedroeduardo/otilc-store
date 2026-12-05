import { demoBrand } from './demo';
import { otilcBrand } from './otilc';
import { brandSlugSchema, type Brand, type BrandSlug } from './schema';

export * from './schema';
export { demoBrand } from './demo';
export { otilcBrand } from './otilc';

export const brands: Readonly<Record<BrandSlug, Brand>> = { otilc: otilcBrand, demo: demoBrand };

/**
 * Pacote da marca para o valor de `STORE_BRAND`. Sem valor, `otilc`. Valor desconhecido lança
 * erro: a configuração errada derruba o boot em vez de cair em outra marca.
 */
export function resolveBrand(value: unknown): Brand {
  if (value === undefined) return brands.otilc;
  const parsed = brandSlugSchema.safeParse(value);
  if (!parsed.success) throw new Error(`Marca desconhecida em STORE_BRAND.`);
  return brands[parsed.data];
}
