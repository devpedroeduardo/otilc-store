import { renderToStaticMarkup } from 'react-dom/server';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminProductDto } from '@otilc/shared';
import { ProductCard } from './product-card';
import { ProductEditor } from './admin/product-editor';
import { LogoMark } from './logo-mark';
import { SiteFooter, SiteHeader } from './site-chrome';
import LoginPage from '@/app/admin/login/page';
import NotFound from '@/app/not-found';

vi.mock('@/components/live-eye-lazy', () => ({
  LiveEye: () => <i data-testid="live-eye" />,
}));
vi.mock('./cart-link', () => ({ CartLink: () => null }));
vi.mock('./admin/login-form', () => ({ LoginForm: () => null }));
vi.mock('@/components/admin/login-form', () => ({ LoginForm: () => null }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

afterEach(() => vi.unstubAllEnvs());

const html = (node: React.ReactElement) => renderToStaticMarkup(node);
const piece = {
  slug: '01-camiseta',
  name: 'Camiseta',
  brand: null,
  priceCents: 9900,
  condition: 8,
  status: 'ACTIVE' as const,
  featured: false,
  category: { slug: 'camisetas', name: 'Camisetas' },
  sizes: ['M'],
  image: null,
} as never;

describe('condição da peça', () => {
  it('o card mostra a régua quando a marca liga e esconde quando desliga', () => {
    expect(html(<ProductCard product={piece} showCondition />)).toContain('cond');
    expect(html(<ProductCard product={piece} showCondition={false} />)).not.toContain('cond');
  });

  it('o editor do painel esconde o campo e segue com o preço', () => {
    const product = {
      slug: 'camiseta',
      name: 'Camiseta',
      brand: null,
      description: null,
      note: null,
      priceCents: 9900,
      condition: 7,
      status: 'DRAFT',
      featured: false,
      category: { slug: 'camisetas', name: 'Camisetas' },
      variants: [],
      images: [],
    } as unknown as AdminProductDto;
    const { unmount } = render(<ProductEditor product={product} role="OWNER" />);
    expect(screen.getByLabelText(/Condição \(0 a 10\)/)).toBeTruthy();
    unmount();
    render(<ProductEditor product={product} role="OWNER" showCondition={false} />);
    expect(screen.queryByLabelText(/Condição \(0 a 10\)/)).toBeNull();
    expect(screen.getByLabelText(/Preço em centavos/)).toBeTruthy();
  });
});

describe('olho vivo', () => {
  it('na otilc, o cabeçalho tem o olho e o wordmark', () => {
    vi.stubEnv('STORE_BRAND', 'otilc');
    const out = html(<LogoMark />);
    expect(out).toContain('data-testid="live-eye"');
    expect(out).toContain('/brands/otilc/tilc.webp');
  });

  it('na demo, só o logo da marca, sem olho', () => {
    vi.stubEnv('STORE_BRAND', 'demo');
    const out = html(<LogoMark />);
    expect(out).not.toContain('live-eye');
    expect(out).toContain('/brands/demo/logo.svg');
    expect(out).toContain('alt="Loja Demo"');
  });

  it('a 404 e o login mostram a imagem do olho só quando a marca liga', () => {
    vi.stubEnv('STORE_BRAND', 'otilc');
    expect(html(<NotFound />)).toContain('/brands/otilc/eye.webp');
    expect(html(<LoginPage />)).toContain('/brands/otilc/eye.webp');
    vi.stubEnv('STORE_BRAND', 'demo');
    expect(html(<NotFound />)).not.toContain('eye.webp');
    expect(html(<LoginPage />)).not.toContain('eye.webp');
  });
});

describe('história da marca', () => {
  it('na otilc, o rodapé tem o footer-mark e o login tem o título da marca', () => {
    vi.stubEnv('STORE_BRAND', 'otilc');
    const footer = html(<SiteFooter />);
    expect(footer).toContain('footer-mark');
    expect(footer).toContain('Veja além');
    expect(html(<LoginPage />)).toContain('além.');
    expect(html(<SiteHeader />)).toContain('OTILC, página inicial');
  });

  it('na demo, sem footer-mark nem título de marca, e com o nome da loja', () => {
    vi.stubEnv('STORE_BRAND', 'demo');
    const footer = html(<SiteFooter />);
    expect(footer).not.toContain('footer-mark');
    expect(footer).toContain('Loja Demo');
    expect(html(<LoginPage />)).not.toContain('<h2>');
    expect(html(<SiteHeader />)).toContain('Loja Demo, página inicial');
  });
});
