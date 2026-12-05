import type { Brand } from './schema';

/** Loja de demonstração: marca fictícia e neutra, grafite com um acento azul. */
export const demoBrand = {
  slug: 'demo',
  name: 'Loja Demo',
  tagline: 'Básicos sem complicação',
  copy: {
    siteTitle: 'Loja Demo',
    siteTitleTemplate: '%s · Loja Demo',
    siteDescription:
      'Loja de demonstração com produtos fictícios, estoque em tempo real e pagamento via Pix.',
    heroTag: 'Coleção de demonstração',
    heroTitle: 'Básicos para o dia a dia.',
    heroLede: 'Peças simples, com estoque em tempo real e pagamento por Pix.',
    footerAbout: 'Loja de demonstração. Os produtos e os pedidos são fictícios.',
    homeAriaLabel: 'Loja Demo, página inicial',
    adminAriaLabel: 'Painel da Loja Demo',
    adminLoginText: 'Acesso só para a equipe da loja. O usuário é criado pelo terminal.',
    logoAlt: 'Loja Demo',
  },
  palette: {
    ink: '#121316',
    ink2: '#17191d',
    ink3: '#1f2126',
    ink4: '#282b31',
    line: '#30333a',
    line2: '#41454d',
    bone: '#f1f2f4',
    bone2: '#c8cbd1',
    ash: '#8b9099',
    steel: '#a7aebb',
    ok: '#6fc993',
    warn: '#ddb062',
    err: '#e9826f',
    info: '#82a9dd',
    chrome: 'linear-gradient(180deg, #5b8def 0%, #5b8def 100%)',
    chromeH: 'linear-gradient(100deg, #5b8def 0%, #5b8def 100%)',
    themeColor: '#121316',
  },
  assets: {
    logo: 'logo.svg',
    logoSmall: 'logo-sm.svg',
    favicon: 'favicon-32.png',
    appleTouchIcon: 'apple-touch-icon.png',
  },
  features: { condition: false, liveEye: false, brandStory: false },
} as const satisfies Brand;
