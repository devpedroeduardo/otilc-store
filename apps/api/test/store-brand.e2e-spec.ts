import request from 'supertest';
import { variants } from '../src/db/schema';
import { seed, seedData } from '../src/db/seed';
import { resetData, setupTestApp, teardownTestApp, type TestContext } from './setup';

interface CatalogItem {
  slug: string;
  name: string;
  brand: string | null;
  condition: number | null;
}

describe('Loja Demo (spec-038, integração com Postgres)', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await setupTestApp();
    await seed(ctx.db, 'demo');
  });
  // Os outros arquivos e2e contam com o Drop 00 da OTILC.
  afterAll(async () => {
    await resetData(ctx.db);
    await teardownTestApp(ctx);
  });

  const http = () => request(ctx.app.getHttpServer());
  const demoNames = seedData.demo.products.map((p) => p.name).sort();

  it('o seed demo tem de 8 a 12 produtos, todos da Loja Demo e sem condição', () => {
    expect(demoNames.length).toBeGreaterThanOrEqual(8);
    expect(demoNames.length).toBeLessThanOrEqual(12);
    for (const p of seedData.demo.products) {
      expect(p.brand).toBe('Loja Demo');
      expect(p.cond).toBeNull();
      expect(p.img).toMatch(/^demo\/[a-z0-9-]+$/);
    }
  });

  it('o catálogo devolve só os produtos do demo-00.json, sem nada da OTILC', async () => {
    const res = await http().get('/api/products?porPagina=48').expect(200);
    const items = res.body.items as CatalogItem[];
    expect(res.body.total).toBe(demoNames.length);
    expect(items.map((p) => p.name).sort()).toEqual(demoNames);
    for (const item of items) {
      expect(item.brand).toBe('Loja Demo');
      expect(item.condition).toBeNull();
    }
    expect(JSON.stringify(res.body)).not.toMatch(/OTILC/i);
  });

  it('categorias e detalhe de cada produto também não citam a OTILC', async () => {
    const categories = await http().get('/api/categories').expect(200);
    expect(categories.body.map((c: { slug: string }) => c.slug)).toEqual(
      seedData.demo.categories.map((c) => c.id),
    );
    expect(JSON.stringify(categories.body)).not.toMatch(/OTILC/i);

    const list = await http().get('/api/products?porPagina=48').expect(200);
    for (const { slug } of list.body.items as CatalogItem[]) {
      const detail = await http().get(`/api/products/${slug}`).expect(200);
      expect(JSON.stringify(detail.body)).not.toMatch(/OTILC/i);
      expect(detail.body.images[0].url).toMatch(/^\/products\/demo\/[a-z0-9-]+-800\.webp$/);
    }
  });

  it('estoque (spec-042): 20 por variação na demo; o seed da OTILC segue com 1', async () => {
    const demoStock = await ctx.db.select({ stock: variants.stock }).from(variants);
    expect(demoStock).toHaveLength(demoNames.length);
    expect(demoStock.every((v) => v.stock === 20)).toBe(true);

    await seed(ctx.db, 'otilc');
    const otilcStock = await ctx.db.select({ stock: variants.stock }).from(variants);
    expect(otilcStock).toHaveLength(seedData.otilc.products.length);
    expect(otilcStock.every((v) => v.stock === 1)).toBe(true);
  });
});
