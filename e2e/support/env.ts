/**
 * Endereços dos testes E2E da loja + painel. Portas próprias (não as do `npm run dev`) para
 * nunca reaproveitar um servidor ligado no banco de desenvolvimento.
 */
export const API_PORT = Number(process.env.E2E_API_PORT ?? 3336);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 3006);
export const STUB_PORT = Number(process.env.E2E_STUB_PORT ?? 3337);
export const STUB_URL = `http://127.0.0.1:${STUB_PORT}`;
export const API_URL = `http://localhost:${API_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;

/** Marca da execução: `STORE_BRAND=demo` sobe API e loja como Loja Demo (spec-039). */
export const E2E_BRAND: 'otilc' | 'demo' = process.env.STORE_BRAND === 'demo' ? 'demo' : 'otilc';

/** Banco exclusivo dos testes E2E do navegador. */
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgres://otilc:otilc@localhost:5432/otilc_test_e2e';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * Os testes truncam tabelas: só rodam contra um Postgres local e nunca contra o banco
 * `otilc` de desenvolvimento.
 */
export function assertE2EDatabaseUrl(url: string): void {
  const parsed = new URL(url);
  const name = parsed.pathname.replace(/^\//, '');
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(`E2E bloqueado: o host "${parsed.hostname}" do banco não é local.`);
  }
  if (!name.startsWith('otilc_test')) {
    throw new Error(`E2E bloqueado: o banco "${name}" não é de teste (esperado otilc_test*).`);
  }
}

/** Credenciais geradas no globalSetup; só existem em memória (process.env), nunca em arquivo. */
export function adminCredentials(role: 'OWNER' | 'STAFF'): { email: string; password: string } {
  const email = process.env[`E2E_${role}_EMAIL`];
  const password = process.env[`E2E_${role}_PASSWORD`];
  if (!email || !password) throw new Error('Admin de teste ausente: o globalSetup não rodou.');
  return { email, password };
}

/** CEPs que o stub do frete trata de forma especial (e2e/support/stub-server.ts). */
export const FAIL_CEP = '69900000';
export const UNKNOWN_CEP = '62999999';
