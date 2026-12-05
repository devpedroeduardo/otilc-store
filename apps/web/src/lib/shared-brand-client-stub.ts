/**
 * No navegador, este módulo ocupa o lugar de `@otilc/shared/dist/brand` (ver `next.config.ts`).
 * O shared é CommonJS e o webpack não consegue descartar o que o componente cliente não usa:
 * sem a troca, o pacote de TODAS as marcas iria no JS servido, inclusive o da marca que a loja
 * não é. O pacote de marca só vale no servidor (`lib/brand.ts`).
 */
export const brands = {};

export function resolveBrand(): never {
  throw new Error('O pacote de marca só pode ser lido no servidor.');
}
