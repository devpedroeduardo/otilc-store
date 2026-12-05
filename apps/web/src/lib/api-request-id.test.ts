// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const headersMock = vi.fn();
vi.mock('next/headers', () => ({ headers: () => headersMock() }));

import { getCategories } from './api';
import { registerRequestIdProvider } from './request-id';
import { adminApi } from './admin-api';

// Na subida do servidor, o instrumentation.ts faz este registro.
beforeEach(() => registerRequestIdProvider());
afterEach(() => {
  vi.restoreAllMocks();
  headersMock.mockReset();
});

function stubFetch() {
  const fetchMock = vi.fn(async () => new Response('[]', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function sentHeaders(fetchMock: ReturnType<typeof stubFetch>): Record<string, string> {
  const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
  return (init.headers ?? {}) as Record<string, string>;
}

describe('id de correlação nas chamadas à API', () => {
  it('o catálogo manda x-request-id com o id da requisição', async () => {
    headersMock.mockResolvedValue(new Headers({ 'x-request-id': 'req-42' }));
    const fetchMock = stubFetch();
    await getCategories();
    expect(sentHeaders(fetchMock)['x-request-id']).toBe('req-42');
  });

  it('sem requisição em curso, chama a API sem o cabeçalho', async () => {
    headersMock.mockRejectedValue(new Error('fora de uma requisição'));
    const fetchMock = stubFetch();
    await getCategories();
    expect(sentHeaders(fetchMock)['x-request-id']).toBeUndefined();
  });

  it('o admin no servidor (com cookie) manda x-request-id e mantém o cookie', async () => {
    headersMock.mockResolvedValue(new Headers({ 'x-request-id': 'req-7' }));
    const fetchMock = stubFetch();
    await adminApi.products('sid=1');
    const sent = sentHeaders(fetchMock);
    expect(sent['x-request-id']).toBe('req-7');
    expect(sent.cookie).toBe('sid=1');
  });

  it('a verificação de sessão no servidor manda x-request-id', async () => {
    headersMock.mockResolvedValue(new Headers({ 'x-request-id': 'req-8' }));
    const fetchMock = stubFetch();
    await adminApi.session('sid=1');
    expect(sentHeaders(fetchMock)['x-request-id']).toBe('req-8');
  });
});
