/**
 * No navegador, este módulo ocupa o lugar de `@otilc/shared/dist/brand` (ver `next.config.ts`).
 * O shared é CommonJS e o webpack não consegue descartar o que o componente cliente não usa:
 * sem a troca, o pacote de TODAS as marcas iria no JS servido, inclusive o da marca que a loja
 * não é. O pacote de marca só vale no servidor (`lib/brand.ts`).
 *
 * Cada nome que o `dist/brand` real exporta existe aqui como getter que lança erro. Assim, um
 * componente cliente que importe um deles falha na hora, e não com `undefined` no navegador.
 * O `__exportStar` do shared só lê os nomes; o erro vem quando o valor é usado.
 *
 * Exceção: `otilcBrand` e `demoBrand` ficam de fora. O nome da primeira cita a marca, e a checagem
 * do CI proíbe a OTILC no JS servido da Loja Demo. Quem os importar num componente cliente recebe
 * `undefined`; o certo é ler a marca pelo servidor (`getBrand`) e passar por props.
 */
const NAMES = ['BRAND_SLUGS', 'brandSlugSchema', 'brandSchema', 'brands', 'resolveBrand'];

for (const name of NAMES) {
  Object.defineProperty(exports, name, {
    enumerable: true,
    get() {
      throw new Error(`"${name}" (pacote de marca) só pode ser lido no servidor.`);
    },
  });
}
