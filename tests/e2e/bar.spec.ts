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

test('the Lab’s tab hides nothing of the bar with the text spacing of WCAG 1.4.12', async ({
  browser,
}) => {
  // The policy refuses a style that is no part of the site; a reader's own is not asked.
  const context = await browser.newContext({ bypassCSP: true });
  const page = await context.newPage();
  await page.goto('/lab');
  await page.addStyleTag({
    content:
      '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }',
  });
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390, 640, 660, 680, 700, 720, 740, 768, 800, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const { sideways, tab, boxes } = await page.evaluate(() => {
      const box = (element: Element | null) => {
        const { left, right, top, bottom } = (element ?? document.body).getBoundingClientRect();
        return { left, right, top, bottom };
      };
      return {
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        tab: box(document.querySelector('.lab-tab')),
        boxes: [...document.querySelectorAll('.bar a')].map(box),
      };
    });
    const at = `at ${String(width)} pixels`;
    expect(sideways, at).toBeLessThanOrEqual(0);
    for (const { left, bottom } of boxes) {
      expect(left >= tab.right || bottom <= tab.top, at).toBe(true);
    }
  }
  await context.close();
});

test('the focus ring of a link in the Lab’s bar is seen on all four sides', async ({ page }) => {
  await page.goto('/lab');
  // From the keyboard, so that the focus shows its ring.
  await page.keyboard.press('Tab');
  for (const width of [390, 700, 768, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    for (const link of await page.locator('.bar a').all()) {
      await link.focus();
      const { name, line, onPaper, top } = await page.evaluate(() => {
        const link = document.activeElement ?? document.body;
        const style = getComputedStyle(link);
        const reach =
          Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
        const near = reach + 2;
        const { left, right, top: above, bottom } = link.getBoundingClientRect();
        return {
          name: link.textContent.trim(),
          line: style.outlineStyle,
          top: above - reach,
          // The paper has the ring's own colour: the ring stands clear of it by two pixels or more.
          onPaper: [...document.querySelectorAll('.lab, .lab-tab')].some((paper) => {
            const box = paper.getBoundingClientRect();
            return (
              left - near < box.right &&
              right + near > box.left &&
              above - near < box.bottom &&
              bottom + near > box.top
            );
          }),
        };
      });
      expect(line, name).toBe('solid');
      expect(onPaper, `${name} at ${String(width)} pixels`).toBe(false);
      expect(top, name).toBeGreaterThanOrEqual(0);
    }
  }
});

test('the bar wraps where the reader’s own font is very large, and the page stays as wide as the window', async ({
  page,
}) => {
  const browser = await page.context().newCDPSession(page);
  for (const [width, size] of [
    [390, 24],
    [390, 32],
    [320, 32],
    [768, 32],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await browser.send('Page.setFontSizes', { fontSizes: { standard: size } });
    for (const path of ['/', '/lab', '/cases']) {
      await page.goto(path);
      const { root, past } = await page.evaluate(async () => {
        await document.fonts.ready;
        return {
          root: getComputedStyle(document.documentElement).fontSize,
          past: [...document.querySelectorAll('.bar a')]
            .filter((link) => link.getBoundingClientRect().right > innerWidth)
            .map((link) => link.textContent.trim()),
        };
      });
      expect(root).toBe(`${String(size)}px`);
      expect(past, `${path} at ${String(width)} pixels, ${root}`).toEqual([]);
    }
  }
});
