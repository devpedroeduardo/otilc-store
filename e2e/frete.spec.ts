import { expect, test, type Page } from '@playwright/test';
import { orderStatus, releaseOrder } from './support/db';
import { chooseShipping } from './support/flows';
import { FAIL_CEP, UNKNOWN_CEP } from './support/env';

// Frete por CEP (spec-044), contra a API real com o Melhor Envio e o ViaCEP simulados pelo stub
// local (e2e/support/stub-server.ts). Cada teste usa uma peça própria do Drop 00.

const createdOrders: string[] = [];
test.setTimeout(120_000);

test.afterEach(async () => {
  for (const id of createdOrders.splice(0)) await releaseOrder(id);
});

interface OrderBody {
  id: string;
  number: number;
  subtotalCents: number;
  shippingCents: number;
  totalCents: number;
  shipping: { method: string; serviceName: string; deliveryDays: number } | null;
}

async function addToCart(page: Page, card: RegExp) {
  await page.goto('/');
  await page.locator('.grid .card', { hasText: card }).first().click();
  await page.getByRole('button', { name: 'Adicionar ao carrinho' }).click();
  await page.getByRole('link', { name: 'Ver carrinho' }).click();
  await expect(page).toHaveURL(/\/carrinho$/);
}

async function fillCustomer(page: Page) {
  await page.getByLabel('Nome').fill('Ana Souza');
  await page.getByLabel('E-mail').fill('ana@example.com');
  await page.getByLabel('WhatsApp com DDD').fill('(85) 99999-0000');
}

function orderResponse(page: Page) {
  return page.waitForResponse(
    (r) => r.url().endsWith('/api/orders') && r.request().method() === 'POST',
  );
}

test('frete: compra com transportadora, endereço autopreenchido e total com frete', async ({
  page,
}) => {
  await addToCart(page, /Air Force 1/);
  await fillCustomer(page);

  // Sem frete escolhido, o pedido não sai.
  await page.getByRole('button', { name: 'Finalizar pedido' }).click();
  await expect(page.getByText('Calcule o frete e escolha uma opção de entrega.')).toBeVisible();

  await chooseShipping(page, /PAC/, '62010-000');
  // O serviço com erro no provedor não aparece; o resto vem ordenado por preço.
  await expect(page.getByRole('radio', { name: /\.Package/ })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: /SEDEX/ })).toBeVisible();

  // O ViaCEP (pelo stub) preenche o endereço; o número o cliente digita.
  await expect(page.getByLabel('Rua', { exact: true })).toHaveValue('Rua de Exemplo');
  await expect(page.getByLabel('Cidade', { exact: true })).toHaveValue('Cidade Exemplo');
  await expect(page.getByLabel('UF', { exact: true })).toHaveValue('CE');
  await page.getByLabel('Número', { exact: true }).fill('100');

  await expect(page.getByText('R$ 23,79').first()).toBeVisible();
  const total = page.locator('.total-line.total');
  await expect(total).toContainText('R$ 203,79');

  const created = orderResponse(page);
  await page.getByRole('button', { name: 'Finalizar pedido' }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const order = (await response.json()) as OrderBody;
  createdOrders.push(order.id);
  expect(order).toMatchObject({
    subtotalCents: 18000,
    shippingCents: 2379,
    totalCents: 20379,
    // 7 dias do provedor + 2 de preparo
    shipping: { method: 'carrier', serviceName: 'PAC', deliveryDays: 9 },
  });

  await expect(page).toHaveURL((url) => url.pathname === `/pedido/${order.id}`);
  const summary = page.getByRole('region', { name: `Pedido nº ${order.number}` });
  await expect(summary).toContainText('Frete');
  await expect(summary).toContainText('PAC (Correios), até 9 dias úteis');
  await expect(summary).toContainText('R$ 203,79');
  expect(await orderStatus(order.number)).toBe('PENDING_PAYMENT');
});

test('frete: compra com retirada não pede endereço', async ({ page }) => {
  await addToCart(page, /dnwr/);
  await fillCustomer(page);
  await chooseShipping(page, /Retirada/);
  await expect(page.locator('.shipping-option', { hasText: 'Retirada' })).toContainText('Grátis');
  await expect(page.getByLabel('Rua', { exact: true })).toHaveCount(0);

  const created = orderResponse(page);
  await page.getByRole('button', { name: 'Finalizar pedido' }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const order = (await response.json()) as OrderBody;
  createdOrders.push(order.id);
  expect(order.shippingCents).toBe(0);
  expect(order.totalCents).toBe(order.subtotalCents);
  expect(order.shipping).toMatchObject({ method: 'pickup', serviceName: 'Retirada' });

  await expect(page).toHaveURL((url) => url.pathname === `/pedido/${order.id}`);
  await expect(page.getByRole('region', { name: `Pedido nº ${order.number}` })).toContainText(
    'Retirada em: Rua de Exemplo, 100',
  );
});

test('frete: entrega local só para CEP da faixa e endereço manual quando o CEP não é achado', async ({
  page,
}) => {
  await addToCart(page, /Celtics/);

  await chooseShipping(page, /Entrega local/, '62010-000');
  await expect(page.locator('.shipping-option', { hasText: 'Entrega local' })).toContainText(
    'R$ 10,00',
  );

  // Fora da faixa de Sobral não há entrega local; a retirada continua valendo.
  await page.getByLabel('CEP de entrega').fill('01001-000');
  await page.getByRole('button', { name: 'Calcular frete' }).click();
  await expect(page.getByRole('radio', { name: /Retirada/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Entrega local/ })).toHaveCount(0);

  // CEP que o ViaCEP não conhece: o cliente digita o endereço.
  await page.getByLabel('CEP de entrega').fill(UNKNOWN_CEP);
  await page.getByRole('button', { name: 'Calcular frete' }).click();
  await page.getByRole('radio', { name: /SEDEX/ }).check();
  await expect(page.getByText('Não achamos o endereço pelo CEP. Preencha à mão.')).toBeVisible();
  await page.getByLabel('Rua', { exact: true }).fill('Rua Digitada');
  await expect(page.getByLabel('Rua', { exact: true })).toHaveValue('Rua Digitada');
});

test('frete: falha da cotação mostra o aviso, as opções locais e o botão de tentar de novo', async ({
  page,
}) => {
  await addToCart(page, /Celtics/);
  await chooseShipping(page, /Retirada/, FAIL_CEP.replace(/^(\d{5})/, '$1-'));

  await expect(
    page.getByText('Não conseguimos calcular o frete agora. Tente de novo em instantes.'),
  ).toBeVisible();
  await expect(page.getByRole('radio', { name: /PAC/ })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: /Retirada/ })).toBeChecked();

  // Tentar de novo refaz a cotação (o stub ainda falha para este CEP).
  const again = page.waitForResponse(
    (r) => r.url().endsWith('/api/shipping/quotes') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Tentar de novo' }).click();
  expect((await again).status()).toBe(201);
  await expect(
    page.getByText('Não conseguimos calcular o frete agora. Tente de novo em instantes.'),
  ).toBeVisible();
});
