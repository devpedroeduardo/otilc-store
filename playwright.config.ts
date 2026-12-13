import { defineConfig, devices } from '@playwright/test';
import {
  API_PORT,
  API_URL,
  assertE2EDatabaseUrl,
  E2E_BRAND,
  E2E_DATABASE_URL,
  STUB_PORT,
  STUB_URL,
  WEB_PORT,
  WEB_URL,
} from './e2e/support/env';

assertE2EDatabaseUrl(E2E_DATABASE_URL);

/**
 * E2E da loja e do painel contra a API real (spec-006). Sobe API e loja em portas próprias,
 * ligadas no banco de teste; o globalSetup migra, popula e cria os admins.
 */
export default defineConfig({
  testDir: './e2e',
  // Na Loja Demo (STORE_BRAND=demo) roda só o spec que prova a marca; na OTILC, tudo menos ele.
  ...(E2E_BRAND === 'demo'
    ? { testMatch: /marca-demo\.spec\.ts$/ }
    : { testIgnore: /marca-demo\.spec\.ts$/ }),
  outputDir: './e2e/.results/test-results',
  globalSetup: './e2e/global-setup.ts',
  // Os testes compartilham o estoque do mesmo banco: um de cada vez.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { outputFolder: './e2e/.results/report', open: 'never' }]],
  use: {
    baseURL: WEB_URL,
    locale: 'pt-BR',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // Stub do Melhor Envio e do ViaCEP (spec-044): o E2E nunca chama o provedor de verdade.
      command: 'npx tsx e2e/support/stub-server.ts',
      url: `http://127.0.0.1:${STUB_PORT}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      // tsx direto (sem --env-file): o apps/api/.env de desenvolvimento não entra em jogo.
      command: 'npx tsx src/db/migrate.ts && npx tsx src/main.ts',
      cwd: './apps/api',
      url: `${API_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NODE_ENV: 'test',
        PORT: String(API_PORT),
        DATABASE_URL: E2E_DATABASE_URL,
        WEB_ORIGIN: WEB_URL,
        ORDER_HOLD_MINUTES: '30',
        STORE_BRAND: E2E_BRAND,
        // Frete (spec-044): tudo fictício e apontando para o stub local.
        MELHOR_ENVIO_TOKEN: 'token-ficticio-e2e',
        MELHOR_ENVIO_API_URL: STUB_URL,
        MELHOR_ENVIO_USER_AGENT: 'Loja E2E (frete@example.com)',
        VIACEP_API_URL: STUB_URL,
        SHIPPING_ORIGIN_CEP: '60000000',
        SHIPPING_CARRIER_SERVICES: '1,2,3',
        SHIPPING_HANDLING_DAYS: '2',
        SHIPPING_PICKUP_ADDRESS: 'Rua de Exemplo, 100, Centro, Cidade Exemplo (CE)',
        SHIPPING_PICKUP_DAYS: '1',
        SHIPPING_LOCAL_CEP_RANGES: '62000000-62099999',
        SHIPPING_LOCAL_PRICE_CENTS: '1000',
        SHIPPING_LOCAL_DAYS: '2',
      },
    },
    {
      // O cache de fetch do Next guardaria IDs de um seed anterior: começa vazio a cada execução.
      // Na Loja Demo a loja sobe como em produção (build + start): o `next dev` escreve no HTML
      // o caminho dos arquivos de código (que leva o nome do repositório) e o nome do cookie, e o
      // spec da marca procura menções à OTILC no HTML servido.
      command:
        E2E_BRAND === 'demo'
          ? `rm -rf .next && npx next build && npx next start -p ${WEB_PORT}`
          : `rm -rf .next/cache/fetch-cache && npx next dev -p ${WEB_PORT}`,
      cwd: './apps/web',
      // O Playwright sobe os servidores ANTES do globalSetup (que faz o seed) e confere a prontidão
      // com um GET nesta URL. A home busca o catálogo, e o data cache do Next (revalidate de 30 s)
      // guardaria o catálogo vazio daquele instante, que o primeiro teste leria. A página de login
      // do painel não busca catálogo.
      url: `${WEB_URL}/admin/login`,
      reuseExistingServer: false,
      timeout: E2E_BRAND === 'demo' ? 300_000 : 180_000,
      // Variáveis do processo têm precedência sobre o .env.local.
      env: {
        API_URL,
        NEXT_PUBLIC_API_URL: API_URL,
        NEXT_PUBLIC_ADMIN_MOCK: '0',
        STORE_BRAND: E2E_BRAND,
        NEXT_TELEMETRY_DISABLED: '1',
      },
    },
  ],
});
