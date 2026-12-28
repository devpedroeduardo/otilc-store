import { expect, test, type Page } from '@playwright/test';
import { releaseOrder } from './support/db';
import { createOrder } from './support/flows';
import {
  expectNoSideScroll,
  expectPaidScreen,
  expectReadableWithoutJs,
  expectScreensFit,
  SIZES,
} from './support/redesign';

// Redesign da loja (spec-047): layout nas duas larguras, leitura sem JavaScript e movimento.

const SLUG = '06-celtics-larry-bird';
const ORDER_SLUG = '07-camiseta-branca';

const createdOrders: string[] = [];

test.afterEach(async () => {
  for (const id of createdOrders.splice(0)) await releaseOrder(id);
});

for (const size of SIZES) {
  test(`telas cabem em ${size.width} px e o Finalizar fica ao alcance`, async ({
    page,
    request,
  }) => {
    const order = await createOrder(request, ORDER_SLUG);
    createdOrders.push(order.id);
    await expectScreensFit(page, size, SLUG, order.id);
  });
}

test('home e produto são legíveis sem JavaScript', async ({ browser, baseURL }) => {
  await expectReadableWithoutJs(browser, baseURL!, {
    title: /Veja\s*além/i,
    cards: 17,
    slug: SLUG,
    name: 'Celtics · Larry Bird',
    price: /R\$/,
  });
});

for (const size of SIZES) {
  test(`topo da home cabe em ${size.width} px antes de as fontes chegarem`, async ({ page }) => {
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
    await page.setViewportSize(size);
    await page.goto('/');
    await expectNoSideScroll(page, 'home sem as fontes da marca');
    const boxes = await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('.hero h1')!);
      const title = range.getBoundingClientRect();
      const text = document.querySelector('.hero .lede')!.getBoundingClientRect();
      return { right: title.right, bottom: title.bottom, left: text.left, top: text.top };
    });
    expect(boxes.right <= boxes.left || boxes.bottom <= boxes.top).toBe(true);
    expect(boxes.right).toBeLessThanOrEqual(size.width);
  });
}

/** Guarda, em cada página carregada, quando a pálpebra do topo começa a abrir e quanto tudo dura. */
async function watchOpening(
  page: Page,
): Promise<{ count: () => Promise<number>; longest: () => Promise<number> }> {
  await page.addInitScript(() => {
    const w = window as unknown as { openings: number; longest: number };
    w.openings = 0;
    w.longest = 0;
    document.addEventListener(
      'animationstart',
      (e) => {
        if (e.animationName === 'eye-lids') w.openings += 1;
        for (const a of document.getAnimations()) {
          if (!(a instanceof CSSAnimation) || !a.animationName.startsWith('eye-')) continue;
          w.longest = Math.max(w.longest, Number(a.effect?.getComputedTiming().endTime ?? 0));
        }
      },
      true,
    );
  });
  return {
    count: () => page.evaluate(() => (window as unknown as { openings: number }).openings),
    longest: () => page.evaluate(() => (window as unknown as { longest: number }).longest),
  };
}

test('o olho se abre uma vez por visita, em até 1 s', async ({ page, browser, baseURL }) => {
  const opening = await watchOpening(page);
  await page.goto('/');
  await expect.poll(opening.count).toBe(1);
  // Duração da animação mais longa da abertura, com atraso, em milissegundos.
  const longest = await opening.longest();
  expect(longest).toBeGreaterThan(0);
  expect(longest).toBeLessThanOrEqual(1000);
  await expect(page.locator('html')).toHaveAttribute('data-eye-seen', '');

  // Recarregar a página e voltar à home pela logo não repetem a abertura.
  await page.reload();
  await expect(page.locator('.live-eye-hero')).toBeVisible();
  await page.goto(`/produto/${SLUG}`);
  await page.locator('.site-header .brand').first().click();
  await expect(page.locator('.live-eye-hero')).toBeVisible();
  await page.waitForTimeout(300);
  expect(await opening.count()).toBe(0);

  // Outra visita (aba nova, sem a marca da sessão) vê a abertura.
  const context = await browser.newContext({ baseURL });
  const other = await context.newPage();
  const otherOpening = await watchOpening(other);
  await other.goto('/');
  await expect.poll(otherOpening.count).toBe(1);
  await context.close();
});

test('"Ver as peças" responde durante a abertura do olho', async ({ page }) => {
  // Dez vezes mais devagar: o clique cai no meio da abertura em qualquer máquina.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
  await page.goto('/', { waitUntil: 'commit' });
  const button = page.getByRole('link', { name: 'Ver as peças' });
  await button.waitFor();
  const running = await button.evaluate((link: HTMLElement) => {
    const opening = document
      .getAnimations()
      .some(
        (a) =>
          a instanceof CSSAnimation && a.animationName === 'eye-lids' && a.playState === 'running',
      );
    const box = link.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { opening, reachable: top === link || link.contains(top) };
  });
  expect(running).toEqual({ opening: true, reachable: true });
  await button.click();
  await expect(page).toHaveURL(/#pecas$/);
  await expect(page.locator('#pecas')).toBeInViewport();
});

test('movimento reduzido: olho aberto, sem abertura e sem deslocamento', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const opening = await watchOpening(page);
  // Guarda a duração de cada animação das trocas de tela.
  await page.addInitScript(() => {
    const w = window as unknown as { swaps: number[] };
    w.swaps = [];
    const start = document.startViewTransition?.bind(document);
    if (!start) return;
    document.startViewTransition = ((update: ViewTransitionUpdateCallback) => {
      const transition = start(update);
      void transition.ready.then(() => {
        for (const a of document.getAnimations()) {
          const effect = a.effect as KeyframeEffect | null;
          if (effect?.pseudoElement?.startsWith('::view-transition'))
            w.swaps.push(Number(effect.getComputedTiming().endTime));
        }
      });
      return transition;
    }) as typeof document.startViewTransition;
  });

  await page.goto('/');
  const eye = page.locator('.live-eye-hero');
  await expect(eye).toBeVisible();
  const state = await eye.evaluate((root) => ({
    lids: getComputedStyle(root.querySelector('.le-blink')!).transform,
    brow: getComputedStyle(root.querySelector('.le-brow')!).transform,
    blue: getComputedStyle(root.querySelector('.le-globe-blue')!).opacity,
  }));
  expect(state).toEqual({ lids: 'none', brow: 'none', blue: '0' });
  expect(await opening.count()).toBe(0);

  // Apertar o botão não o encolhe.
  const button = page.getByRole('link', { name: 'Ver as peças' });
  await button.hover();
  await page.mouse.down();
  expect(await button.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await page.mouse.up();

  // A troca de tela acontece sem percurso: todas as animações têm duração zero.
  await page.locator('.grid .card').first().click();
  await expect(page).toHaveURL(/\/produto\//);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const swaps = await page.evaluate(() => (window as unknown as { swaps: number[] }).swaps);
  expect(swaps.filter((ms) => ms > 0)).toEqual([]);
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`pagamento confirmado: íris azul uma vez e volta à prata (${reducedMotion})`, async ({
    page,
    request,
  }) => {
    await page.emulateMedia({ reducedMotion });
    const order = await createOrder(request, ORDER_SLUG);
    createdOrders.push(order.id);
    await page.addInitScript(() => {
      const w = window as unknown as { blue: string[] };
      w.blue = [];
      for (const type of ['animationstart', 'animationend'] as const) {
        document.addEventListener(
          type,
          (e) => {
            if (e.animationName === 'eye-confirm') w.blue.push(type);
          },
          true,
        );
      }
    });
    await expectPaidScreen(page, order.id);
    const blue = () => page.evaluate(() => (window as unknown as { blue: string[] }).blue);
    const iris = page.locator('.live-eye-paid .le-globe-blue');
    if (reducedMotion === 'reduce') expect(await blue()).toEqual([]);
    else await expect.poll(blue).toEqual(['animationstart', 'animationend']);
    await expect(iris).toHaveCSS('opacity', '0');
  });
}
