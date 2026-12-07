import path from 'node:path';
import type { NextConfig } from 'next';
import { assertAdminMockOff } from './src/lib/admin-mock-guard';
import { assertBrandConfigured } from './src/lib/brand';

// Falha o build de produção da Vercel com o mock do admin ligado (spec-016).
assertAdminMockOff(process.env);
// Falha o build de produção sem STORE_BRAND, em vez de sair com a marca OTILC (spec-042).
assertBrandConfigured(process.env);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // O pacote compartilhado é TypeScript compilado no monorepo.
  transpilePackages: ['@otilc/shared'],
  output: 'standalone',
  // Valor fixo no build: sem isso o mock do admin (com nomes de outra marca) iria no JS servido.
  env: { NEXT_PUBLIC_ADMIN_MOCK: process.env.NEXT_PUBLIC_ADMIN_MOCK ?? '0' },
  webpack(config, { isServer, webpack }) {
    // spec-039: o pacote de marca fica fora do JS do navegador (ver o stub). Este hook vale só
    // para o webpack: com `--turbopack` ele é ignorado e o pacote de todas as marcas volta ao JS
    // do navegador. O passo de CI que procura a OTILC em `.next/static` pega essa regressão.
    if (!isServer) {
      const stub = path.resolve(process.cwd(), 'src/lib/shared-brand-client-stub.js');
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(
          /^\.\/brand$/,
          (resource: { context?: string; request: string }) => {
            if (/[\\/]shared[\\/]dist$/.test(resource.context ?? '')) resource.request = stub;
          },
        ),
      );
    }
    return config;
  },
  // spec-037: liga o <ViewTransition> do React (transições entre páginas). No Next 15.5 ele só existe
  // atrás desta flag; sem ela, components/view-transition.tsx vira repasse e nada quebra.
  experimental: { viewTransition: true },
  async rewrites() {
    return [
      {
        source: '/api/admin/:path*',
        destination: `${process.env.API_URL ?? 'http://localhost:3333'}/api/admin/:path*`,
      },
    ];
  },
};

export default nextConfig;
