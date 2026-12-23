import { expect, test } from '@playwright/test';

// Nothing moves under a reader's eyes: not when the typefaces arrive after the words, as on a slow
// line, and not when the Lab's still page becomes the live one.

/** How long the typefaces are held back, in milliseconds. */
const FONTS_AFTER = 1_000;
/** How long the Lab's worker is held back: the still page has been drawn by then. */
const WORKER_AFTER = 500;
/** Half of what counts as good (0.1). */
const MOST = 0.05;

/** Adds up what the browser says has moved without being asked to. */
const WATCH = `
  window.__shift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) window.__shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
`;

for (const width of [390, 768, 1440]) {
  for (const path of ['/lab', '/colophon', '/', '/cases/vote-for-anyone']) {
    test(`${path} stands still while its typefaces arrive, at ${String(width)} pixels`, async ({
      page,
    }) => {
      const later = (address: RegExp, after: number) =>
        page.route(address, async (route) => {
          await new Promise((resolve) => setTimeout(resolve, after));
          await route.continue();
        });
      await later(/\.woff2?$/, FONTS_AFTER);
      await later(/\/worker-[\w-]+\.js$/, WORKER_AFTER);
      await page.addInitScript(WATCH);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      if (path === '/lab') {
        await expect(page.locator('canvas.lab-live')).toBeVisible({ timeout: 15_000 });
      }
      await page.evaluate(() => document.fonts.ready);
      expect(
        await page.evaluate(() => [...document.fonts].some(({ status }) => status === 'loaded')),
      ).toBe(true);
      // What moves is told with the next frames.
      await page.waitForTimeout(500);
      const moved = await page.evaluate(() => (window as unknown as { __shift: number }).__shift);
      expect(moved).toBeLessThan(MOST);
    });
  }
}

// A seed's letters are of different widths, and so are a typeface and the one that stands in for it.
test('what shares a line in the Lab’s head depends on the window alone, never on a seed or a typeface', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/lab');
  await expect(page.locator('canvas.lab-live')).toBeVisible({ timeout: 15_000 });
  for (const width of [320, 390, 560, 640, 700, 768, 820, 896, 960, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const lines = await page.evaluate(() => {
      const seed = document.getElementById('lab-seed');
      const head = document.querySelector<HTMLElement>('.lab-title-row');
      const badge = document.getElementById('lab-verdict');
      if (seed === null || head === null || badge === null) throw new Error('no head');
      const heights: number[] = [];
      for (const words of ['No rule broken so far', 'Answers not linearizable']) {
        badge.textContent = words;
        for (const letters of ['1111-1111', 'AAAA-AAAA']) {
          for (const face of ['', 'Arial']) {
            seed.textContent = letters;
            head.style.fontFamily = face;
            heights.push(Math.round(head.getBoundingClientRect().height));
          }
        }
      }
      return heights;
    });
    // A line more would be 28 pixels at the least; the faces' own heights differ by a pixel or two.
    expect(Math.max(...lines) - Math.min(...lines), String(width)).toBeLessThan(6);
  }
});
