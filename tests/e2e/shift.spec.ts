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
