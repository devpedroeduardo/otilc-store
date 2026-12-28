import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { formatBRL } from '@otilc/shared';
import { AddToCart } from '@/components/add-to-cart';
import { Condition, conditionLabel } from '@/components/condition';
import { Gallery } from '@/components/gallery';
import { ProductCard, pieceNumber } from '@/components/product-card';
import { ApiError, getProduct, getProducts } from '@/lib/api';
import { getBrand } from '@/lib/brand';
import { PageTransition, ViewTransition } from '@/components/view-transition';
import '../../compra.css';

export const dynamic = 'force-dynamic';

type Params = Promise<{ slug: string }>;

async function load(slug: string) {
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) notFound();
  try {
    return await getProduct(slug);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const product = await load((await params).slug);
  return {
    title: product.name,
    description: `${product.name}${product.brand ? ` · ${product.brand}` : ''} por ${formatBRL(product.priceCents)}.`,
  };
}

export default async function ProductPage({ params }: { params: Params }) {
  const { features, name } = getBrand();
  const product = await load((await params).slug);
  // "Mais peças" é um extra: se a lista falhar, a página do produto continua de pé.
  const related = await getProducts({ categoria: product.category.slug, pagina: 1 })
    .then((page) =>
      page.items.filter((p) => p.slug !== product.slug && p.status === 'ACTIVE').slice(0, 4),
    )
    .catch(() => []);
  const num = pieceNumber(product.slug);
  const out = product.status !== 'ACTIVE';
  const category = product.category.name.toLowerCase();

  return (
    <PageTransition>
      <div>
        <div className="wrap">
          <ol className="crumbs" aria-label="Você está em">
            <li>
              <Link href="/">Loja</Link>
            </li>
            <li>
              <Link href={`/?categoria=${product.category.slug}#pecas`}>
                {product.category.name}
              </Link>
            </li>
            <li aria-current="page">{product.name}</li>
          </ol>
          <article className="product">
            <Gallery images={product.images} out={out} slug={product.slug} />
            <div className="info">
              <div className="kicker">
                <span>{product.brand ?? product.category.name}</span>
                {num && <span className="piece-number">{num}</span>}
              </div>
              <h1 className={product.name.length > 45 ? 'long' : undefined}>{product.name}</h1>
              <div className="price-row">
                <span className="big-price">{formatBRL(product.priceCents)}</span>
                <span className="unique">Peça única</span>
              </div>
              <AddToCart product={product} />
              {features.condition && (
                <div className="cond-box">
                  <Condition value={product.condition} large />
                  <p>
                    <strong>{conditionLabel(product.condition)}</strong>
                    {product.condition !== null && `Condição medida pela ${name}, de 0 a 10.`}
                  </p>
                </div>
              )}
              {product.note && <p className="note">“{product.note}”</p>}
              {product.description && <p className="desc">{product.description}</p>}
              <ul className="perks">
                <li>
                  <strong>Reserva de 30 minutos</strong>
                  Ao finalizar o pedido, a peça sai da loja enquanto você paga.
                </li>
                <li>
                  <strong>Pix com confirmação automática</strong>A página confirma o pagamento
                  sozinha, sem comprovante.
                </li>
                <li>
                  <strong>Pagamento pelo Mercado Pago</strong>Você paga no app do seu banco, sem
                  criar conta na loja.
                </li>
              </ul>
            </div>
          </article>
        </div>

        {related.length > 0 && (
          <section className="related section" aria-labelledby="titulo-mais">
            <div className="wrap">
              <div className="section-head">
                <h2 id="titulo-mais">Mais {category}</h2>
                <Link href={`/?categoria=${product.category.slug}#pecas`} className="btn btn-ghost">
                  Ver tudo em {category}
                </Link>
              </div>
              <div className="grid">
                {related.map((p) => (
                  <ViewTransition key={p.slug}>
                    <ProductCard product={p} showCondition={features.condition} />
                  </ViewTransition>
                ))}
              </div>
            </div>
          </section>
        )}
      </div>
    </PageTransition>
  );
}
