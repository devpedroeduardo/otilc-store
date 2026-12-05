import type { Brand } from './schema';

/** A marca de hoje, igual ao que a loja mostrava antes da spec-038. */
export const otilcBrand = {
  slug: 'otilc',
  name: 'OTILC',
  tagline: 'Veja além',
  copy: {
    siteTitle: 'OTILC · Veja além',
    siteTitleTemplate: '%s · OTILC',
    siteDescription:
      'Loja da OTILC. Peças selecionadas, com estoque em tempo real e pagamento via Pix.',
    heroTag: 'Drop 00 no ar',
    heroTitle: 'Veja',
    heroHighlight: 'além.',
    heroLede:
      'Streetwear seminovo, garimpado peça por peça. Cada item tem uma unidade só, com a condição medida de 0 a 10 e pagamento por Pix.',
    footerAbout:
      'Streetwear seminovo, garimpado peça por peça. Cada item tem uma unidade só: quando vende, não volta.',
    homeAriaLabel: 'OTILC, página inicial',
    adminAriaLabel: 'Painel OTILC',
    adminLoginText: 'Acesso só para a equipe da OTILC. O usuário é criado pelo terminal.',
    logoAlt: 'OTILC',
  },
  palette: {
    ink: '#09090a',
    ink2: '#111113',
    ink3: '#19191c',
    ink4: '#222226',
    line: '#2a2a2e',
    line2: '#3a3a40',
    bone: '#ecebe7',
    bone2: '#d4d2cd',
    ash: '#8f8f95',
    steel: '#b9bcc2',
    ok: '#7ad49a',
    warn: '#e8b86a',
    err: '#f08b7f',
    info: '#8fb4e8',
    chrome:
      'linear-gradient(180deg, #ffffff 0%, #c9ccd1 34%, #6f7279 52%, #e2e4e7 74%, #9a9da3 100%)',
    chromeH:
      'linear-gradient(100deg, #9a9da3 0%, #ffffff 22%, #6f7279 46%, #e2e4e7 70%, #c9ccd1 100%)',
    themeColor: '#09090a',
  },
  assets: {
    logo: 'logo.webp',
    logoSmall: 'logo-sm.webp',
    favicon: 'favicon-32.png',
    appleTouchIcon: 'apple-touch-icon.png',
    eye: 'eye.webp',
    wordmark: 'tilc.webp',
  },
  features: { condition: true, liveEye: true, brandStory: true },
} as const satisfies Brand;
