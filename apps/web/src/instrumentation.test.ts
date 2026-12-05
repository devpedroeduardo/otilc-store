import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sentry = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureRequestError: vi.fn(),
  setTag: vi.fn(),
  withScope: vi.fn(),
}));
vi.mock('@sentry/nextjs', () => sentry);

const DSN = 'https://chave@o0.ingest.example.test/1';

// O Sentry do navegador entra por import() dinâmico: espera as promessas pendentes.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.resetModules();
  sentry.withScope.mockImplementation((fn: (scope: { setTag: typeof sentry.setTag }) => void) =>
    fn({ setTag: sentry.setTag }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('Sentry desligado (sem NEXT_PUBLIC_SENTRY_DSN)', () => {
  it('o servidor não chama init nem captura', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    const mod = await import('./instrumentation');
    await mod.register();
    mod.onRequestError(new Error('x'), { path: '/', method: 'GET', headers: {} }, {
      routerKind: 'App Router',
      routePath: '/',
      routeType: 'render',
      renderSource: 'react-server-components',
    } as never);
    expect(sentry.init).not.toHaveBeenCalled();
    expect(sentry.captureRequestError).not.toHaveBeenCalled();
  });

  it('o navegador não chama init', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '   ');
    await import('./instrumentation-client');
    await flush();
    expect(sentry.init).not.toHaveBeenCalled();
  });

  it('as telas de erro não reportam', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    const { reportError } = await import('./lib/report-error');
    reportError(new Error('x'));
    await flush();
    expect(sentry.captureException).not.toHaveBeenCalled();
  });
});

describe('Sentry ligado', () => {
  it('o servidor inicia sem tracing, sem PII e com o beforeSend compartilhado', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'abc123');
    const mod = await import('./instrumentation');
    await mod.register();
    const { scrubEvent } = await import('./lib/sentry-scrub');
    expect(sentry.init).toHaveBeenCalledTimes(1);
    const options = sentry.init.mock.calls[0]?.[0];
    expect(options).toMatchObject({
      dsn: DSN,
      release: 'abc123',
      tracesSampleRate: 0,
      beforeSend: scrubEvent,
      dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [] },
    });
  });

  it('o navegador inicia sem tracing nem replay', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    await import('./instrumentation-client');
    await vi.waitFor(() => expect(sentry.init).toHaveBeenCalledTimes(1));
    const options = sentry.init.mock.calls[0]?.[0];
    expect(options).toMatchObject({ tracesSampleRate: 0, replaysSessionSampleRate: 0 });
    expect(options.integrations).toBeUndefined();
  });

  it('o erro do servidor leva a tag correlation_id só quando o id é válido', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    const mod = await import('./instrumentation');
    const context = { routerKind: 'App Router', routePath: '/', routeType: 'render' } as never;
    mod.onRequestError(
      new Error('a'),
      { path: '/', method: 'GET', headers: { 'x-request-id': 'req-9' } },
      context,
    );
    expect(sentry.setTag).toHaveBeenCalledWith('correlation_id', 'req-9');
    sentry.setTag.mockClear();
    mod.onRequestError(
      new Error('b'),
      { path: '/', method: 'GET', headers: { 'x-request-id': 'ruim id' } },
      context,
    );
    expect(sentry.setTag).not.toHaveBeenCalled();
    expect(sentry.captureRequestError).toHaveBeenCalledTimes(2);
  });
});

describe('id de correlação no servidor', () => {
  it('na subida do servidor, liga a leitura do id às chamadas à API', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    const key = Symbol.for('store.requestIdProvider');
    const registry = globalThis as unknown as Record<symbol, unknown>;
    delete registry[key];
    const mod = await import('./instrumentation');
    await mod.register();
    expect(typeof registry[key]).toBe('function');
    delete registry[key];
  });
});
