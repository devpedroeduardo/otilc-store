import { z } from 'zod';

// ---------------------------------------------------------------------------
// Marca configurável (spec-038). A API e a loja escolhem o pacote pela env `STORE_BRAND`.
// ---------------------------------------------------------------------------

export const BRAND_SLUGS = ['otilc', 'demo'] as const;
export const brandSlugSchema = z.enum(BRAND_SLUGS);
export type BrandSlug = z.infer<typeof brandSlugSchema>;

const text = z.string().trim().min(1).max(300);

/** Valor de token CSS. Sem `;`, chaves ou `<>`, para não escapar da declaração no `:root`. */
const cssValue = z
  .string()
  .min(1)
  .max(500)
  .regex(/^[^;{}<>]+$/, 'Valor CSS inválido.');

/** Nome de arquivo dentro de `/brands/<slug>/`: sem barra, sem `..`, só imagem. */
const assetFile = z
  .string()
  .max(100)
  .regex(/^[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)*\.(?:webp|png|svg|ico|jpg)$/, 'Arquivo inválido.');

export const brandSchema = z.object({
  slug: brandSlugSchema,
  name: z.string().trim().min(1).max(60),
  tagline: text.optional(),
  /** Textos de apresentação que a loja mostra (metadata, hero, rótulos, login do admin). */
  copy: z.object({
    siteTitle: text,
    /** Modelo do Next.js para o título das páginas internas, com `%s`. */
    siteTitleTemplate: text.regex(/%s/, 'Precisa conter %s.'),
    siteDescription: text,
    heroTag: text,
    heroTitle: text,
    /** Fim do título do hero em destaque (o `<em>` cromado na OTILC). */
    heroHighlight: text.optional(),
    heroLede: text,
    footerAbout: text,
    homeAriaLabel: text,
    adminAriaLabel: text,
    adminLoginText: text,
    logoAlt: text,
  }),
  /** Valores dos tokens de cor de `globals.css` (nomes em camelCase) e a cor do navegador. */
  palette: z.object({
    ink: cssValue,
    ink2: cssValue,
    ink3: cssValue,
    ink4: cssValue,
    line: cssValue,
    line2: cssValue,
    bone: cssValue,
    bone2: cssValue,
    ash: cssValue,
    steel: cssValue,
    ok: cssValue,
    warn: cssValue,
    err: cssValue,
    info: cssValue,
    chrome: cssValue,
    chromeH: cssValue,
    themeColor: z.string().regex(/^#[0-9a-f]{6}$/, 'Cor hexadecimal inválida.'),
  }),
  /** Arquivos relativos a `/brands/<slug>/`. */
  assets: z.object({
    logo: assetFile,
    logoSmall: assetFile,
    favicon: assetFile,
    appleTouchIcon: assetFile,
    eye: assetFile.optional(),
    wordmark: assetFile.optional(),
  }),
  features: z.object({
    /** Mostra a condição da peça (0 a 10). Banco e API continuam aceitando `null`. */
    condition: z.boolean(),
    liveEye: z.boolean(),
    brandStory: z.boolean(),
  }),
});
export type Brand = z.infer<typeof brandSchema>;
/** Mesmo tipo, no nome que a loja usa para os DTOs do shared. */
export type BrandDto = Brand;
