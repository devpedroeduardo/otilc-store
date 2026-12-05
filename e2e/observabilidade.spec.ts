import { expect, test } from '@playwright/test';

// spec-041: id de correlação na resposta, tela de erro em pt-BR e nenhum tráfego ao Sentry.
// O e2e roda sem NEXT_PUBLIC_SENTRY_DSN, então o Sentry fica desligado.

test('a home responde com x-request-id', async ({ request }) => {
  const res = await request.get('/');
  expect(res.status()).toBe(200);
  expect(res.headers()['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
});

test('a loja devolve o x-request-id recebido quando ele é válido', async ({ request }) => {
  const res = await request.get('/', { headers: { 'x-request-id': 'teste-corr-123' } });
  expect(res.headers()['x-request-id']).toBe('teste-corr-123');
});

test('id inválido é trocado por um UUID novo', async ({ request }) => {
  const res = await request.get('/', { headers: { 'x-request-id': 'ruim com espaco' } });
  expect(res.headers()['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
});

test('página que estoura erro mostra a tela em pt-BR, sem detalhe técnico e sem Sentry', async ({
  page,
}) => {
  const sentryHosts: string[] = [];
  page.on('request', (req) => {
    const { hostname } = new URL(req.url());
    if (/(^|\.)(sentry\.io|ingest\.[a-z.]*sentry\.io)$/.test(hostname)) sentryHosts.push(hostname);
  });
  // Um item nulo no carrinho guardado derruba o render do carrinho no navegador.
  await page.addInitScript(() => {
    window.localStorage.setItem('otilc:cart:v1', '[null]');
  });
  await page.goto('/');
  await expect(page.getByText('Algo deu errado')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tentar de novo' })).toBeVisible();
  await expect(page.locator('body')).not.toContainText('TypeError');
  await expect(page.locator('body')).not.toContainText('Cannot read');
  expect(sentryHosts).toEqual([]);
});
