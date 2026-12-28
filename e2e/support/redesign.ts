import { expect, type Browser, type Page } from '@playwright/test';
import { chooseShipping } from './flows';

/** Larguras do redesign (spec-047): celular e computador. */
export const SIZES = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
] as const;

/** A página cabe na largura da tela. O excesso aparece na mensagem de erro, em pixels. */
export async function expectNoSideScroll(page: Page, screen: string): Promise<void> {
  const extra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(extra, `${screen}: sobra na horizontal`).toBeLessThanOrEqual(0);
}

/**
 * Percorre home, produto, carrinho, pagamento e pedido em uma largura. No carrinho, depois do
 * frete com endereço (o formulário mais longo), o Finalizar tem de estar ao alcance: no computador,
 * sem rolar a página; no celular, no fim dela.
 */
export async function expectScreensFit(
  page: Page,
  size: (typeof SIZES)[number],
  slug: string,
  orderId: string,
): Promise<void> {
  await page.setViewportSize(size);
  await page.goto('/');
  await expect(page.locator('.grid .card').first()).toBeVisible();
  await expectNoSideScroll(page, 'home');

  await page.goto(`/produto/${slug}`);
  await expectNoSideScroll(page, 'produto');
  await page.getByRole('button', { name: 'Adicionar ao carrinho' }).click();
  await expect(page.getByRole('link', { name: 'Ver carrinho' })).toBeVisible();
  await expectNoSideScroll(page, 'produto com a peça no carrinho');

  await page.goto('/carrinho');
  const finish = page.getByRole('button', { name: 'Finalizar pedido' });
  await expect(finish).toBeVisible();
  await expectNoSideScroll(page, 'carrinho');

  await chooseShipping(page, /PAC/);
  await expect(page.getByRole('textbox', { name: 'Rua' })).toBeVisible();
  await expectNoSideScroll(page, 'dados e entrega');
  if (size.width < 900) await finish.scrollIntoViewIfNeeded();
  await expect(finish).toBeInViewport({ ratio: 1 });
  // `trial` confere que nada cobre o botão, sem criar o pedido.
  await finish.click({ trial: true });

  await page.goto(`/pedido/${orderId}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expectNoSideScroll(page, 'pedido');
}

/** Sem JavaScript, home e produto ainda mostram título, peças, fotos e preço. */
export async function expectReadableWithoutJs(
  browser: Browser,
  baseURL: string,
  expected: { title: RegExp; cards: number; slug: string; name: string; price: RegExp },
): Promise<void> {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  const page = await context.newPage();
  const loaded = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((img) => (img as HTMLImageElement).naturalWidth > 0);

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(expected.title);
  await expect(page.locator('.grid .card')).toHaveCount(expected.cards);
  await expect(page.locator('.grid .card h3').first()).toBeVisible();
  await expect(page.locator('.grid .card .price').first()).toHaveText(/R\$/);
  await expect.poll(() => loaded('.grid .card img')).toBe(true);

  await page.goto(`/produto/${expected.slug}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(expected.name);
  await expect(page.locator('.product .big-price').first()).toHaveText(expected.price);
  await expect.poll(() => loaded('.gallery img')).toBe(true);
  await context.close();
}

/** Responde a consulta do Pix deste pedido no navegador. `paid()` confirma na próxima consulta. */
export async function stubPix(page: Page, orderId: string): Promise<{ paid: () => void }> {
  let approved = false;
  await page.route(`**/api/orders/${orderId}/pix`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        orderId,
        orderStatus: approved ? 'PAID' : 'PENDING_PAYMENT',
        status: approved ? 'APPROVED' : 'PENDING',
        amountCents: 5000,
        qrCode: '000201teste',
        qrCodeBase64: 'AAAA',
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
    }),
  );
  return { paid: () => (approved = true) };
}

/** Pagamento confirmado com a página aberta: título novo e as três etapas concluídas. */
export async function expectPaidScreen(page: Page, orderId: string): Promise<void> {
  const pix = await stubPix(page, orderId);
  await page.goto(`/pedido/${orderId}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pagamento do pedido');
  const steps = page.getByRole('list', { name: 'Etapas da compra' });
  await expect(steps.locator('[aria-current="step"]')).toHaveText('Pagamento Pix');
  await expect(page.getByRole('heading', { name: 'Aguardando pagamento' })).toBeVisible();
  pix.paid();
  await expect(page.getByRole('heading', { name: 'Pagamento confirmado' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pedido pago');
  await expect(steps.locator('.done')).toHaveCount(3);
  await expect(steps.locator('[aria-current="step"]')).toHaveCount(0);
}
