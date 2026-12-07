import { resolveBrand, type Brand, type BrandSlug } from '@otilc/shared';

/**
 * Marca obrigatória em produção (spec-042). No build da Vercel (`VERCEL=1`) e em qualquer build
 * ou servidor com `NODE_ENV=production`, sem `STORE_BRAND` a loja para em vez de sair com a
 * cara da OTILC. `next dev` e os testes seguem sem a variável. O `next.config.ts` chama esta
 * função para o `next build` falhar logo no início, com a mensagem abaixo.
 */
export function assertBrandConfigured(env: Record<string, string | undefined>): void {
  if (env.STORE_BRAND) return;
  if (env.VERCEL !== '1' && env.NODE_ENV !== 'production') return;
  throw new Error(
    'STORE_BRAND ausente no build de produção da loja. Defina otilc ou demo ' +
      '(na Vercel, em Environment Variables, valendo para o build e o runtime).',
  );
}

/**
 * Marca ativa da loja (spec-039). Lida no servidor a partir de `STORE_BRAND`; sem valor, `otilc`
 * só fora de produção (ver `assertBrandConfigured`).
 * Só Server Components e módulos de servidor importam este arquivo: componente cliente recebe
 * por props apenas o que exibe, para o JS servido numa marca não carregar o pacote da outra.
 */
export function getBrand(): Brand {
  assertBrandConfigured(process.env);
  return resolveBrand(process.env.STORE_BRAND || undefined);
}

/** Caminho público de um arquivo do pacote de marca. */
export function brandAsset(brand: Brand, file: string): string {
  return `/brands/${brand.slug}/${file}`;
}

/** Fontes da identidade. A Loja Demo usa a pilha do sistema (ver `[data-brand]` no CSS). */
const FONT_STYLESHEETS: Partial<Record<BrandSlug, string>> = {
  otilc:
    'https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..100,400..900&family=Instrument+Serif:ital@0;1&family=Space+Mono:wght@400;700&display=swap',
};

export function brandFontsHref(brand: Brand): string | undefined {
  return FONT_STYLESHEETS[brand.slug];
}

/** Nome do token CSS de cada cor do pacote (`themeColor` não é token). */
const TOKEN_NAMES = {
  ink: '--ink',
  ink2: '--ink-2',
  ink3: '--ink-3',
  ink4: '--ink-4',
  line: '--line',
  line2: '--line-2',
  bone: '--bone',
  bone2: '--bone-2',
  ash: '--ash',
  steel: '--steel',
  ok: '--ok',
  warn: '--warn',
  err: '--err',
  info: '--info',
  chrome: '--chrome',
  chromeH: '--chrome-h',
} as const satisfies Record<Exclude<keyof Brand['palette'], 'themeColor'>, string>;

/** `:root { --ink: ...; }` com a paleta da marca. Os valores já passam pelo schema do shared. */
export function paletteCss(brand: Brand): string {
  const lines = (Object.keys(TOKEN_NAMES) as (keyof typeof TOKEN_NAMES)[]).map(
    (key) => `${TOKEN_NAMES[key]}:${brand.palette[key]}`,
  );
  return `:root{${lines.join(';')}}`;
}

/** Chave do carrinho no navegador. Na OTILC continua `otilc:cart:v1`, para não perder carrinhos. */
export function cartStorageKey(brand: Brand): string {
  return `${brand.slug}:cart:v1`;
}
