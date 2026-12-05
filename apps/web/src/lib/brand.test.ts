import { afterEach, describe, expect, it, vi } from 'vitest';
import { brandAsset, brandFontsHref, cartStorageKey, getBrand, paletteCss } from './brand';

afterEach(() => vi.unstubAllEnvs());

describe('marca ativa', () => {
  it('sem STORE_BRAND, usa a otilc', () => {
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
