import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertBrandConfigured,
  brandAsset,
  brandFontsHref,
  cartStorageKey,
  getBrand,
  paletteCss,
} from './brand';

afterEach(() => vi.unstubAllEnvs());

describe('marca ativa', () => {
  it('fora de produção, sem STORE_BRAND, usa a otilc', () => {
    vi.stubEnv('STORE_BRAND', '');
    expect(getBrand().slug).toBe('otilc');
  });

  it('lê a demo e recusa valor desconhecido', () => {
    vi.stubEnv('STORE_BRAND', 'demo');
    expect(getBrand().slug).toBe('demo');
    vi.stubEnv('STORE_BRAND', 'outra');
    expect(() => getBrand()).toThrow();
  });

  it('a chave do carrinho da otilc continua a de hoje', () => {
    vi.stubEnv('STORE_BRAND', 'otilc');
    expect(cartStorageKey(getBrand())).toBe('otilc:cart:v1');
  });

  it('monta caminhos de asset e a paleta da marca', () => {
    vi.stubEnv('STORE_BRAND', 'demo');
    const brand = getBrand();
    expect(brandAsset(brand, brand.assets.logo)).toBe('/brands/demo/logo.svg');
    const css = paletteCss(brand);
    expect(css).toContain('--ink:#121316');
    expect(css).toContain('--chrome-h:');
    expect(css).not.toContain('#09090a');
    expect(brandFontsHref(brand)).toBeUndefined();
  });

  it('a otilc carrega as fontes da identidade', () => {
    vi.stubEnv('STORE_BRAND', 'otilc');
    expect(brandFontsHref(getBrand())).toContain('fonts.googleapis.com');
  });
});

describe('marca obrigatória em produção (spec-042)', () => {
  it('no build da Vercel ou com NODE_ENV=production, recusa STORE_BRAND ausente ou vazia', () => {
    for (const env of [
      { VERCEL: '1' },
      { VERCEL: '1', NODE_ENV: 'development', STORE_BRAND: '' },
      { NODE_ENV: 'production' },
      { NODE_ENV: 'production', STORE_BRAND: '' },
    ]) {
      expect(() => assertBrandConfigured(env)).toThrow(
        /STORE_BRAND ausente no build de produção da loja/,
      );
    }
  });

  it('com a marca definida, passa em produção', () => {
    for (const STORE_BRAND of ['otilc', 'demo']) {
      expect(() => assertBrandConfigured({ VERCEL: '1', STORE_BRAND })).not.toThrow();
      expect(() => assertBrandConfigured({ NODE_ENV: 'production', STORE_BRAND })).not.toThrow();
    }
  });

  it('em dev e teste, sem a marca, não faz nada', () => {
    for (const NODE_ENV of [undefined, 'development', 'test']) {
      expect(() => assertBrandConfigured({ NODE_ENV })).not.toThrow();
    }
  });

  it('getBrand em produção, sem a marca, não cai na otilc', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STORE_BRAND', '');
    expect(() => getBrand()).toThrow(/STORE_BRAND ausente/);
    vi.stubEnv('STORE_BRAND', 'demo');
    expect(getBrand().slug).toBe('demo');
  });
});
