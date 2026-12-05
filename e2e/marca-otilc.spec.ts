import { expect, test } from '@playwright/test';

// Na OTILC (marca padrão) a loja continua igual à de antes da spec-039.
test('marca OTILC: title, logo e olho vivo na home', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('OTILC · Veja além');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
    'href',
    '/brands/otilc/favicon-32.png',
  );
  const logo = page.locator('.site-header .logo-mark img');
  await expect(logo).toHaveAttribute('src', '/brands/otilc/tilc.webp');
  await expect(logo).toHaveAttribute('alt', 'OTILC');
  await expect(page.locator('.hero-eye .live-eye')).toBeVisible();
  await expect(page.locator('.footer-mark')).toHaveText('Veja além');
});
