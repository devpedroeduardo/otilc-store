import { sql } from 'drizzle-orm';
import { resolveBrand, toCents, type BrandSlug } from '@otilc/shared';
import { connectionOverride, createDatabase, isDatabaseSslDisabled, type Database } from './client';
import { categories, productImages, products, variants } from './schema';
import demo from './seed-data/demo-00.json';
import drop from './seed-data/drop-00.json';

interface DropProduct {
  no: string;
  cat: string;
  name: string;
  brand?: string;
  size?: string;
  price: number;
  cond: number | null;
  img: string;
  note?: string;
  feature?: boolean;
}

/** Peso e medidas do produto embalado, por categoria (spec-044). */
interface SeedPackage {
  weightGrams: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
}

interface SeedData {
  categories: { id: string; name: string; package: SeedPackage }[];
  products: DropProduct[];
  /** Prefixo do SKU. O SKU sai no catálogo, então a demo não pode herdar o da OTILC. */
  skuPrefix: string;
  /** Estoque de cada variação: 1 no Drop 00 (peça única); 20 na demo, para vários testarem juntos. */
  stock: number;
}

/** Catálogo de cada marca (spec-038): o Drop 00 na OTILC e produtos fictícios na Loja Demo. */
export const seedData: Record<BrandSlug, SeedData> = {
  otilc: { ...drop, products: drop.products as DropProduct[], skuPrefix: 'OTILC-D00-', stock: 1 },
  demo: { ...demo, products: demo.products as DropProduct[], skuPrefix: 'DEMO-' },
};

/** Hosts de banco aceitos pela seed: máquina local, loopback e o serviço `db` do docker compose. */
const LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1', 'db']);

/**
 * Garante que a URL aponta para um banco local. A seed faz TRUNCATE em todas as tabelas, então
 * só pode rodar contra `localhost`, `127.0.0.1` ou o serviço `db` do docker compose.
 * Função pura (só recebe a URL) para poder ser testada sem banco.
 */
export function assertLocalDatabaseUrl(url: string): void {
  const { host } = databaseTarget(url);
  if (!LOCAL_DB_HOSTS.has(host)) {
    throw new Error(
      `Seed bloqueada: o host "${host || '(vazio)'}" do banco não é local. ` +
        `Permitidos: ${[...LOCAL_DB_HOSTS].join(', ')}.`,
    );
  }
}

/**
 * Usuário e host em que o `pg` vai conectar. O guard compara com o que está escrito na URL, então
 * recusa o que faria o `pg` ir para outro lugar: host ou usuário na query (`?host=`), mais de um
 * host e host codificado com `%` (o `pg` decodifica, a comparação não).
 */
function databaseTarget(url: string): { user: string; host: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('DATABASE_URL inválida: não foi possível identificar o host do banco.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL inválida: use postgres:// ou postgresql://.');
  }
  const override = connectionOverride(parsed);
  if (override) {
    throw new Error(
      `Seed bloqueada: a DATABASE_URL traz "${override}" na query, que troca o destino.`,
    );
  }
  if (/[,%]/.test(parsed.hostname)) {
    throw new Error('Seed bloqueada: a DATABASE_URL tem mais de um host ou host codificado.');
  }
  return { user: decodeURIComponent(parsed.username), host: parsed.hostname };
}

/**
 * Decide se a seed pode rodar e com qual marca (spec-042). No banco local vale a regra da API:
 * sem STORE_BRAND, a OTILC. Banco remoto só para a Loja Demo publicada, com três condições:
 * SEED_REMOTE_TARGET igual a `<usuário>@<host>` da DATABASE_URL (no pooler do Supabase o host é
 * da região e o usuário `postgres.<ref>` é que aponta o projeto), STORE_BRAND=demo escrito e
 * DATABASE_CA_CERT para o SSL verificado. No Postgres do VPS (spec-043), sem SSL na rede Docker
 * privada, DATABASE_SSL=disable vale no lugar do CA, com a mesma validação da API. A seed da OTILC
 * nunca roda fora da máquina local.
 */
export function seedTarget(
  url: string,
  env: {
    STORE_BRAND?: string;
    SEED_REMOTE_TARGET?: string;
    DATABASE_CA_CERT?: string;
    DATABASE_SSL?: string;
  },
): BrandSlug {
  const { user, host } = databaseTarget(url);
  if (LOCAL_DB_HOSTS.has(host)) return resolveBrand(env.STORE_BRAND || undefined).slug;
  if (!user || env.SEED_REMOTE_TARGET !== `${user}@${host}`) {
    throw new Error(
      `Seed bloqueada: o host "${host || '(vazio)'}" do banco não é local. ` +
        `Permitidos: ${[...LOCAL_DB_HOSTS].join(', ')}. ` +
        'Banco remoto só na Loja Demo, com SEED_REMOTE_TARGET igual a <usuário>@<host> da DATABASE_URL.',
    );
  }
  if (env.STORE_BRAND !== 'demo') {
    throw new Error(
      'Seed bloqueada: em banco remoto, só a Loja Demo (STORE_BRAND=demo). ' +
        'A seed da OTILC nunca roda fora da máquina local.',
    );
  }
  if (!env.DATABASE_CA_CERT && !isDatabaseSslDisabled(env.DATABASE_SSL, url)) {
    throw new Error(
      'Seed bloqueada: em banco remoto, defina DATABASE_CA_CERT (SSL verificado) ' +
        'ou, só no Postgres do VPS, DATABASE_SSL=disable.',
    );
  }
  return 'demo';
}

/** Transforma "Camiseta “dnwr”" em "camiseta-dnwr". */
export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

/**
 * Popula o banco com o catálogo da marca: o Drop 00 da pré-venda (otilc-landing) na OTILC ou os
 * produtos fictícios da Loja Demo. Cada produto vira uma variação: com estoque 1 na OTILC (cada
 * peça tem uma unidade só) e 20 na demo.
 */
export async function seed(db: Database, brand: BrandSlug = 'otilc'): Promise<void> {
  const data = seedData[brand];
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`TRUNCATE order_items, orders, shipping_quotes, product_images, variants, products, categories RESTART IDENTITY CASCADE`,
    );

    const cats = await tx
      .insert(categories)
      .values(data.categories.map((c, i) => ({ slug: c.id, name: c.name, position: i })))
      .returning();
    const catId = new Map(cats.map((c) => [c.slug, c.id]));
    const packages = new Map(data.categories.map((c) => [c.id, c.package]));

    const base = Date.now();
    for (const [i, p] of data.products.entries()) {
      const categoryId = catId.get(p.cat);
      const pack = packages.get(p.cat);
      if (!categoryId || !pack) throw new Error(`Categoria desconhecida: ${p.cat}`);

      const [product] = await tx
        .insert(products)
        .values({
          slug: `${p.no}-${slugify(p.name)}`,
          name: p.name,
          brand: p.brand ?? null,
          note: p.note ?? null,
          priceCents: toCents(p.price),
          condition: p.cond === null ? null : p.cond.toFixed(1),
          featured: Boolean(p.feature),
          ...pack,
          categoryId,
          // Mantém a ordem do drop na ordenação por novidade.
          createdAt: new Date(base - i * 1000),
        })
        .returning({ id: products.id });

      await tx.insert(variants).values({
        productId: product.id,
        sku: `${data.skuPrefix}${p.no}`,
        size: p.size ?? 'Único',
        stock: data.stock,
      });

      await tx.insert(productImages).values({
        productId: product.id,
        url: `/products/${p.img}-800.webp`,
        alt: `${p.name}${p.brand ? ` · ${p.brand}` : ''}`,
        position: 0,
      });
    }
  });
}

if (require.main === module) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Defina DATABASE_URL.');
  const brand = seedTarget(url, process.env);
  const { db, pool } = createDatabase(url);
  seed(db, brand)
    .then(() =>
      console.log(`Seed concluído (${brand}): ${seedData[brand].products.length} produtos.`),
    )
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
