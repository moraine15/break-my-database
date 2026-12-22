import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { pages } from '../support/pages';

// The bar, the same on every page: its four links, the name that leads home, and the mark on the
// page you are on. It has no script and no menu button: everything stands in it at every width.

const LINKS = [
  ['The Lab', '/lab'],
  ['Cases', '/cases'],
  ['Method', '/method'],
  ['Colophon', '/colophon'],
] as const;

/** One page of each kind, with the link that is marked on it and how. */
const KINDS = [
  { path: '/', marked: null, as: null },
  { path: '/lab', marked: 'The Lab', as: 'page' },
  { path: '/cases', marked: 'Cases', as: 'page' },
  // A case is not that page, only below it.
  { path: '/cases/trust-the-clock', marked: 'Cases', as: 'true' },
  { path: '/method', marked: 'Method', as: 'page' },
  { path: '/colophon', marked: 'Colophon', as: 'page' },
  { path: '/no-such-page', marked: null, as: null },
] as const;

const bar = (page: Page) => page.getByRole('banner');
const links = (page: Page) => page.getByRole('navigation', { name: 'Site' }).getByRole('link');

test('every page has the four links in the bar, and the name that leads home', async ({ page }) => {
  for (const { file, address } of pages) {
    await page.goto(address);
    await expect(links(page), file).toHaveText(LINKS.map(([name]) => name));
    for (const [name, href] of LINKS) {
      await expect(links(page).filter({ hasText: name }), file).toHaveAttribute('href', href);
    }
    // On the home page the headline is the name.
    const home = bar(page).getByRole('link', { name: 'Break My Database', exact: true });
    await expect(home, file).toHaveCount(address === '/' ? 0 : 1);
    if (address !== '/') await expect(home, file).toHaveAttribute('href', '/');
  }
});

for (const { path, marked, as } of KINDS) {
  test(`${path} marks ${marked === null ? 'no link' : `"${marked}"`} in the bar`, async ({
    page,
  }) => {
    await page.goto(path);
    const drawn = await links(page).evaluateAll((all) =>
      all.map((link) => {
        const style = getComputedStyle(link);
        const line = style.textDecorationLine === 'none' ? 0 : style.textDecorationThickness;
        return {
          name: link.textContent.trim(),
          current: link.getAttribute('aria-current'),
          line: Number.parseFloat(String(line)),
        };
      }),
    );
    for (const { name, current, line } of drawn) {
      expect(current, name).toBe(name === marked ? as : null);
      // The mark is a shape, a heavy line under the word, so it is there without colour too.
      if (name === marked) expect(line, name).toBeGreaterThanOrEqual(3);
      else expect(line, name).toBe(0);
    }
  });

  test(`the bar of ${path} fits every width, each link 44 pixels high`, async ({ page }) => {
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    for (const width of [320, 390, 640, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      const { sideways, boxes, tab } = await page.evaluate(() => {
        const box = (element: Element) => {
          const { left, right, top, bottom } = element.getBoundingClientRect();
          return { left, right, top, bottom };
        };
        const labTab = document.querySelector('.lab-tab');
        return {
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          boxes: [...document.querySelectorAll('.bar a')].map(box),
          tab: labTab === null ? null : box(labTab),
        };
      });
      const at = `at ${String(width)} pixels`;
      expect(sideways, at).toBeLessThanOrEqual(0);
      expect(boxes, at).toHaveLength(path === '/' ? 4 : 5);
      for (const [place, one] of boxes.entries()) {
        expect(one.bottom - one.top, at).toBeGreaterThanOrEqual(44);
        expect(one.left, at).toBeGreaterThanOrEqual(0);
        expect(one.right, at).toBeLessThanOrEqual(width);
        // Side by side with room between them, or one row under the other. The Lab's own tab rises
        // into the bar's row, and nothing of the bar stands on it.
        for (const other of [...boxes.slice(place + 1), ...(tab === null ? [] : [tab])]) {
          const across = Math.max(other.left - one.right, one.left - other.right);
          const down = Math.max(other.top - one.bottom, one.top - other.bottom);
          // The name is told from the links by the wider gap beside it.
          const room = path !== '/' && place === 0 && other !== tab ? 32 : 8;
          expect(across >= room || down >= 0, `${at}: ${String(across)} by ${String(down)}`).toBe(
            true,
          );
        }
      }
    }
  });
}
