import { expect, test } from '@playwright/test';
import { CASE_ORDER } from '../../src/content/cases.ts';

// The trace pictures as the site's own face draws them. How wide a name comes out is only guessed
// where the picture is laid out (src/picture/geometry.ts); here it is measured.

const ADDRESSES = ['/', '/lab', '/cases', ...CASE_ORDER.map((bug) => `/cases/${bug}`)];

// Without script the home page and the Lab show their still pictures.
test.use({ javaScriptEnabled: false });

for (const width of [390, 768, 1440]) {
  test(`no word of a picture passes the picture's edge at ${String(width)} pixels`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ADDRESSES) {
      await page.goto(path);
      const { pictures, cut } = await page.evaluate(async () => {
        await document.fonts.ready;
        const shown = [...document.querySelectorAll('svg.trace-picture')].filter(
          (svg) => svg.getBoundingClientRect().width > 0,
        );
        return {
          pictures: shown.length,
          cut: shown.flatMap((svg) => {
            const edge = svg.getBoundingClientRect();
            return [...svg.querySelectorAll('text')]
              .filter((text) => {
                // The home page leaves out a name that its folder would cut: it has no place.
                if (getComputedStyle(text).display === 'none') return false;
                const box = text.getBoundingClientRect();
                // Half a pixel for the rounding of a picture drawn at another size.
                return (
                  box.left < edge.left - 0.5 ||
                  box.right > edge.right + 0.5 ||
                  box.top < edge.top - 0.5 ||
                  box.bottom > edge.bottom + 0.5
                );
              })
              .map((text) => text.textContent.trim());
          }),
        };
      });
      expect(pictures, path).toBeGreaterThan(0);
      expect.soft(cut, path).toEqual([]);
    }
  });
}

test('a phone with three pixels to the point is sent a timetable of its own size', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
  });
  const page = await context.newPage();
  for (const path of ['/', '/method']) {
    await page.goto(path);
    const timetable = page.locator('main img[src*="train-schedule"]');
    await timetable.scrollIntoViewIfNeeded();
    await expect
      .poll(() => timetable.evaluate((image: HTMLImageElement) => image.currentSrc))
      .toMatch(/\/pictures\/train-schedule-1100\.webp$/);
  }
  await context.close();
});
