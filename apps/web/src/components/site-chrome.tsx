import Link from 'next/link';
import { CartLink } from './cart-link';
import { getBrand } from '@/lib/brand';
import { LogoMark } from './logo-mark';

/** Cabeçalho da loja. Também usado pela página 404, que fica fora do grupo `(loja)`. */
export function SiteHeader() {
  const { copy } = getBrand();
  return (
    <>
      <a href="#conteudo" className="skip-link">
        Pular para o conteúdo
      </a>
      <header className="site-header" style={{ viewTransitionName: 'site-header' }}>
        <div className="wrap">
          <Link href="/" className="brand" aria-label={copy.homeAriaLabel}>
            <LogoMark />
          </Link>
          <nav className="site-nav" aria-label="Principal">
            <Link href="/#pecas">Peças</Link>
            <Link href="/?ordem=novidades#pecas">Novidades</Link>
            <Link href="/#como-comprar">Como comprar</Link>
          </nav>
          <CartLink />
        </div>
      </header>
    </>
  );
}

export function SiteFooter() {
  const { name, tagline, copy, features } = getBrand();
  const year = new Date().getFullYear();
  return (
    <footer className="site-footer">
      <div className="wrap footer-grid">
        <div>
          <div style={{ marginBottom: 16 }}>
            <LogoMark />
          </div>
          <p>{copy.footerAbout}</p>
        </div>
        <nav aria-label="Loja">
          <h2>Loja</h2>
          <ul>
            <li>
              <Link href="/#pecas">Todas as peças</Link>
            </li>
            <li>
              <Link href="/?ordem=novidades#pecas">Novidades</Link>
            </li>
            <li>
              <Link href="/?ordem=menor-preco#pecas">Menor preço</Link>
            </li>
            <li>
              <Link href="/carrinho">Carrinho</Link>
            </li>
          </ul>
        </nav>
        <div>
          <h2>Compra</h2>
          <ul>
            <li>Pagamento por Pix</li>
            <li>Peça reservada por 30 min</li>
            <li>Confirmação automática</li>
            <li>
              <Link href="/#como-comprar">Como funciona</Link>
            </li>
          </ul>
        </div>
      </div>
      {features.brandStory && tagline && (
        <div className="wrap" aria-hidden="true">
          <span className="footer-mark">{tagline}</span>
        </div>
      )}
      <div className="wrap footer-bottom">
        <span>
          © {year} {name}
        </span>
        <span>Pagamentos processados pelo Mercado Pago</span>
      </div>
    </footer>
  );
}
