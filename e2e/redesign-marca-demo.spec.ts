import { expect, test } from '@playwright/test';
import { releaseOrder } from './support/db';
import { createOrder } from './support/flows';
import {
  expectPaidScreen,
  expectReadableWithoutJs,
  expectScreensFit,
  SIZES,
} from './support/redesign';

// Redesign da loja (spec-047) na Loja Demo. O nome termina em marca-demo.spec.ts para o
// playwright.config.ts rodar este arquivo só com STORE_BRAND=demo.

const createdOrders: string[] = [];

test.afterEach(async () => {
  for (const id of createdOrders.splice(0)) await releaseOrder(id);
});

for (const size of SIZES) {
  test(`demo: telas cabem em ${size.width} px e o Finalizar fica ao alcance`, async ({
    page,
    request,
  }) => {
    const order = await createOrder(request, '10-gorro-de-trico-cinza');
    createdOrders.push(order.id);
    await expectScreensFit(page, size, '09-bone-aba-curva-preto', order.id);
  });
}

test('demo: home e produto são legíveis sem JavaScript', async ({ browser, baseURL, page }) => {
  await expectReadableWithoutJs(browser, baseURL!, {
    title: /Básicos para o dia a dia/,
    cards: 10,
    slug: '03-camiseta-listrada',
    name: 'Camiseta Listrada',
    price: /R\$/,
  });
  // Sem olho vivo, a página não leva o script nem a marca da abertura.
  await page.goto('/');
  await expect(page.locator('html')).not.toHaveAttribute('data-eye-seen', '');
});

test('demo: pagamento confirmado conclui as etapas, sem o olho da OTILC', async ({
  page,
  request,
}) => {
  const order = await createOrder(request, '10-gorro-de-trico-cinza');
  createdOrders.push(order.id);
  await expectPaidScreen(page, order.id);
  await expect(page.locator('.live-eye')).toHaveCount(0);
});
