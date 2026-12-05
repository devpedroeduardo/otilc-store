import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brandSchema, brands, BRAND_SLUGS, demoBrand, otilcBrand, resolveBrand } from './brand';

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

test('otilc e demo passam no brandSchema, cada um com o próprio slug', () => {
  for (const slug of BRAND_SLUGS) {
    const parsed = brandSchema.parse(brands[slug]);
    assert.equal(parsed.slug, slug);
  }
});

test('resolveBrand: sem valor devolve otilc; slug conhecido devolve o pacote', () => {
  assert.equal(resolveBrand(undefined), otilcBrand);
  assert.equal(resolveBrand('otilc'), otilcBrand);
  assert.equal(resolveBrand('demo'), demoBrand);
});

test('resolveBrand: valor desconhecido lança erro, sem cair em marca nenhuma', () => {
  for (const value of ['x', '', 'OTILC', 'Demo', null, 1, {}]) {
    assert.throws(() => resolveBrand(value), /Marca desconhecida/);
  }
});

test('nenhum texto da demo cita a OTILC', () => {
  const texts = strings(demoBrand);
  assert.ok(texts.length > 20);
  for (const t of texts) {
    assert.doesNotMatch(t, /OTILC/i);
    assert.doesNotMatch(t, /veja além/i);
    assert.doesNotMatch(t, /tilc/i);
  }
});

test('a paleta da demo não repete nenhum valor da paleta otilc', () => {
  const otilcValues = new Set<string>(Object.values(otilcBrand.palette));
  for (const [token, value] of Object.entries(demoBrand.palette)) {
    assert.ok(!otilcValues.has(value), `${token} repete ${value}`);
  }
});

test('otilc com as três features ligadas; demo com as três desligadas', () => {
  assert.deepEqual(otilcBrand.features, { condition: true, liveEye: true, brandStory: true });
  assert.deepEqual(demoBrand.features, { condition: false, liveEye: false, brandStory: false });
});

test('brandSchema recusa valor CSS que escapa da declaração e asset fora da pasta', () => {
  const bad = [
    { ...otilcBrand, palette: { ...otilcBrand.palette, ink: '#000; } body { x: y' } },
    { ...otilcBrand, assets: { ...otilcBrand.assets, logo: '../segredo.png' } },
    { ...otilcBrand, assets: { ...otilcBrand.assets, logo: '/brand/logo.webp' } },
    { ...otilcBrand, slug: 'outra' },
  ];
  for (const brand of bad) assert.equal(brandSchema.safeParse(brand).success, false);
});
