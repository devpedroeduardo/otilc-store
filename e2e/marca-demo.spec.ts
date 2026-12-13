import { expect, test, type Page, type Route } from '@playwright/test';
import { releaseOrder } from './support/db';
import { chooseShipping, loginAs } from './support/flows';

// Loja Demo (STORE_BRAND=demo): nenhuma tela mostra a OTILC. Só roda com a marca demo.
// Todas as regex são literais (o Semgrep do CI barra `new RegExp` com variável).

// Valores da paleta da OTILC. O :root da demo não pode ter nenhum deles.
const OTILC_COLORS = [
  '#09090a',
  '#111113',
  '#19191c',
  '#222226',
  '#2a2a2e',
  '#3a3a40',
  '#ecebe7',
  '#d4d2cd',
  '#8f8f95',
  '#b9bcc2',
  '#7ad49a',
  '#e8b86a',
  '#f08b7f',
  '#8fb4e8',
];
const TOKENS = [
  '--ink',
  '--ink-2',
  '--ink-3',
  '--ink-4',
  '--line',
  '--line-2',
  '--bone',
  '--bone-2',
  '--ash',
  '--steel',
  '--ok',
  '--warn',
  '--err',
  '--info',
  '--chrome',
  '--chrome-h',
];
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const requested: string[] = [];
const createdOrders: string[] = [];

test.beforeEach(({ page }) => {
  requested.length = 0;
  page.on('request', (request) => {
    if (request.url().includes('/brands/otilc/')) requested.push(request.url());
  });
});

test.afterEach(async () => {
  for (const id of createdOrders.splice(0)) await releaseOrder(id);
});

/** Confere a tela atual: HTML servido, HTML renderizado, rede, cores e condição. */
async function expectNoOtilc(page: Page, screen: string): Promise<void> {
  const served = await (await page.request.get(page.url())).text();
  const rendered = await page.content();
  for (const [origin, html] of [
    ['servido', served],
    ['renderizado', rendered],
  ] as const) {
    // O trecho em volta do achado entra na mensagem de erro.
    const hit = /.{0,60}(?:OTILC|veja além|tilc).{0,60}/i.exec(html)?.[0] ?? null;
    expect(hit, `${screen} (${origin}): menção à OTILC`).toBeNull();
  }
  expect(requested, `${screen}: pedido a /brands/otilc/`).toEqual([]);
  const values = await page.evaluate(
    (names) =>
      names.map((name) =>
        getComputedStyle(document.documentElement).getPropertyValue(name).trim().toLowerCase(),
      ),
    TOKENS,
  );
  for (const value of values) {
    expect(value, `${screen}: token com cor da OTILC`).not.toBe('');
    for (const color of OTILC_COLORS) expect(value).not.toContain(color);
  }
  await expect(page.locator('.cond'), `${screen}: badge de condição`).toHaveCount(0);
}

test('demo: loja com marca própria, do catálogo ao pedido', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Loja Demo');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
    'href',
    '/brands/demo/favicon-32.png',
  );
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    'href',
    '/brands/demo/apple-touch-icon.png',
  );
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Básicos para o dia a dia');
  await expect(page.locator('.live-eye')).toHaveCount(0);
  await expect(page.locator('.footer-mark')).toHaveCount(0);
  await expect(page.locator('.card')).toHaveCount(10);
  await expectNoOtilc(page, 'home');

  await page.locator('.card', { hasText: 'Camiseta Listrada' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Camiseta Listrada');
  await expectNoOtilc(page, 'produto');

  await page.getByRole('button', { name: 'Adicionar ao carrinho' }).click();
  await page.getByRole('link', { name: 'Ver carrinho' }).click();
  await expect(page).toHaveURL(/\/carrinho$/);
  await expectNoOtilc(page, 'carrinho');

  await page.getByLabel('Nome').fill('Ana Souza');
  await page.getByLabel('E-mail').fill('ana@example.com');
  await page.getByLabel('WhatsApp com DDD').fill('(85) 99999-0000');
  await chooseShipping(page, /Retirada/);
  const created = page.waitForResponse(
    (r) => r.url().endsWith('/api/orders') && r.request().method() === 'POST',
  );
  // Sem credenciais do Mercado Pago no E2E, a cobrança Pix vem simulada.
  await page.route('**/api/orders/*/pix', (route: Route) =>
    route.fulfill({
      status: route.request().method() === 'POST' ? 201 : 200,
      contentType: 'application/json',
      body: JSON.stringify({
        orderId: '3b241101-e2bb-4255-8caf-4136c566a962',
        orderStatus: 'PENDING_PAYMENT',
        status: 'PENDING',
        amountCents: 7900,
        qrCode: '00020126580014br.gov.bcb.pix-teste',
        qrCodeBase64: PNG,
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
    }),
  );
  await page.getByRole('button', { name: 'Finalizar pedido' }).click();
  const order = (await (await created).json()) as { id: string };
  createdOrders.push(order.id);

  await expect(page).toHaveURL((url) => url.pathname === `/pedido/${order.id}`);
  await expect(page.getByRole('heading', { name: 'Aguardando pagamento' })).toBeVisible();
  await expectNoOtilc(page, 'pagamento Pix e página do pedido');
});

test('demo: 404 e login do admin', async ({ page }) => {
  await page.goto('/uma-pagina-que-nao-existe');
  await expect(page.getByRole('heading', { name: 'Não encontrado' })).toBeVisible();
  await expectNoOtilc(page, '404');

  await page.goto('/admin/login');
  await expect(page.getByRole('heading', { name: 'Entrar' })).toBeVisible();
  await expect(page.getByText('Acesso só para a equipe da loja')).toBeVisible();
  await expectNoOtilc(page, 'login do admin');
});

test('demo: painel, produtos, editor e pedidos', async ({ page }) => {
  await loginAs(page, 'OWNER');
  await expect(page.getByRole('link', { name: 'Painel da Loja Demo' })).toBeVisible();
  await expectNoOtilc(page, 'painel');

  await page.goto('/admin');
  await expectNoOtilc(page, 'produtos');

  await page
    .getByRole('row', { name: /Camiseta Listrada/ })
    .getByRole('link', { name: 'Abrir' })
    .click();
  await expect(page).toHaveURL(/\/admin\/products\/[^/]+$/);
  await expect(page.getByLabel('Preço em centavos')).toBeVisible();
  await expect(page.getByLabel(/Condição/)).toHaveCount(0);
  await expectNoOtilc(page, 'editor de produto');

  await page.goto('/admin/orders');
  await expect(page.getByRole('heading', { name: 'Pedidos' })).toBeVisible();
  await expectNoOtilc(page, 'pedidos');
});
