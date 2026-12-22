import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { itinerary, slipRuns } from '../../src/build/runs.ts';
import { CASE_ORDER, cases } from '../../src/content/cases.ts';
import { decodeRunLink } from '../../src/engine/record/link.ts';
import type { RunLink } from '../../src/engine/record/link.ts';

// The home page under its first screen: the six slips, the itinerary, the deck of cases and the
// numbers. They are HTML and CSS alone, so all but the tests that open the Lab hold without script.

const WIDTHS = [320, 390, 768, 1024, 1200, 1280, 1440, 1920];
const CHECKER_ONLY = 'Breaks no rule. Only the checker sees it.';

/** The run in an address of the Lab. */
function linked(href: string | null): RunLink {
  const read = decodeRunLink((href ?? '').replace('/lab#r=', ''));
  if (!read.ok) throw new Error(read.reason);
  return read.link;
}

const cards = (page: Page): Locator => page.locator('.case-card');
/** A card's own link; the other one, on its spine, is for the pointer. */
const linkOf = (card: Locator): Locator => card.getByRole('link', { name: /^Read the case: / });

/** Scrolls to a share of the way the deck is held for: 0 where it is caught, 1 where it is let go. */
async function holdAt(page: Page, share: number): Promise<void> {
  await page.evaluate((part) => {
    const section = document.querySelector('.cases');
    if (section === null) throw new Error('no deck');
    const { top, height } = section.getBoundingClientRect();
    scrollTo({ top: scrollY + top + part * (height - innerHeight), behavior: 'instant' });
  }, share);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

/**
 * Of each card: whether every word of its face can be read. Each line is asked for at its two ends
 * and its middle: it must be inside the window, not see-through, and nothing may lie over it.
 */
const readable = (page: Page): Promise<boolean[]> =>
  cards(page).evaluateAll((all) =>
    all.map((card) => {
      const parts = [...card.querySelectorAll('.case-face > *')];
      return parts.every((part) => {
        if (Number(getComputedStyle(part).opacity) < 0.99) return false;
        const text = document.createRange();
        text.selectNodeContents(part);
        return [...text.getClientRects()].every((line) =>
          [line.left + 2, (line.left + line.right) / 2, line.right - 2].every((x) => {
            const y = (line.top + line.bottom) / 2;
            const seen = document.elementFromPoint(x, y);
            return seen !== null && (part.contains(seen) || seen.contains(part));
          }),
        );
      });
    }),
  );
const OPEN = (place: number): boolean[] => CASE_ORDER.map((_, each) => each === place);

test.describe('without script', () => {
  test.use({ javaScriptEnabled: false });

  test('each section has its heading, and the tabs lead to them and to their pages', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveText([
      'Lab',
      'Five servers must agree',
      'Every run can be replayed',
      'Eight planted bugs, all caught',
      'How much it is tested',
    ]);
    for (const [name, href] of [
      ['Lab', '/lab'],
      ['Runs', '#runs'],
      ['Cases', '/cases'],
      ['Method', '/method'],
      ['Numbers', '#numbers'],
    ] as const) {
      await expect(
        page.locator('.folder-tab').getByRole('link', { name, exact: true }),
      ).toHaveAttribute('href', href);
    }
    for (const id of ['runs', 'numbers'])
      await expect(page.locator(`section#${id}`)).toHaveCount(1);
  });

  test('six slips print six runs, and each leads to the run it prints', async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto('/');
    const slips = page.locator('.slip');
    await expect(slips).toHaveCount(6);
    for (const [place, run] of slipRuns().entries()) {
      const slip = slips.nth(place);
      await expect(slip).toContainText(`Run ${run.seed}`);
      await expect(slip).toContainText(`${String(run.faults.length)} faults and repairs`);
      await expect(slip).toContainText(
        `${run.events.toLocaleString('en')} events in ${run.length}`,
      );
      await expect(slip).toContainText(`${run.answered.toLocaleString('en')} operations answered`);
      await expect(slip).toContainText(run.verdict);
      const link = slip.getByRole('link', { name: `Open run ${run.seed} in the Lab`, exact: true });
      const { description, events } = linked(await link.getAttribute('href'));
      expect(description.seed).toEqual({ high: 0, low: 0x9c4107e2 + place });
      expect(events).toBe(run.events);
    }
  });

  test('the itinerary is read stage by stage, what happened before when, down to its verdict', async ({
    page,
  }) => {
    await page.goto('/');
    const slip = page.locator('.itinerary-slip');
    const { seed, stages, verdict, length, href } = itinerary();
    await expect(slip.getByRole('heading', { level: 3 })).toHaveText(
      stages.map(({ title }) => title),
    );
    for (const [place, { rows }] of stages.entries()) {
      await expect(slip.getByRole('list').nth(place).getByRole('listitem')).toHaveText(
        rows.map(
          ({ what, value }) => new RegExp(`^\\s*${what}\\s+${value.replace('.', '\\.')}\\s*$`),
        ),
      );
    }
    await expect(slip.locator('p').last()).toHaveText(
      new RegExp(`^\\s*${verdict}\\s+${length}\\s*$`),
    );
    const link = page
      .locator('.itinerary')
      .getByRole('link', { name: 'Open this run in the Lab', exact: true });
    await expect(link).toHaveAttribute('href', href);
    await expect(
      page.getByRole('img', { name: `The whole of run ${seed}, from 0 s to ${length}` }),
    ).toHaveAccessibleDescription(/^Run 9C41-07E2 was recorded while this page was built\. /);
  });

  test('eight cards name eight cases, say what catches each, and lead to its page', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(cards(page)).toHaveCount(8);
    for (const [place, bug] of CASE_ORDER.entries()) {
      const card = cards(page).nth(place);
      const { title, card: mistake, caughtBy } = cases[bug];
      await expect(card.getByRole('heading', { level: 3 })).toHaveText(title);
      await expect(card).toContainText(mistake);
      await expect(card).toContainText(
        caughtBy === 'checker'
          ? CHECKER_ONLY
          : `Caught by the rule “${caughtBy.replaceAll('-', ' ')}”`,
      );
      await expect(card.getByRole('link')).toHaveCount(1);
      await expect(card.getByRole('link', { name: `Read the case: ${title}` })).toHaveAttribute(
        'href',
        `/cases/${bug}`,
      );
    }
    await expect(page.getByText(CHECKER_ONLY)).toHaveCount(3);
    await expect(page.getByRole('link', { name: 'All eight cases', exact: true })).toHaveAttribute(
      'href',
      '/cases',
    );
  });
});

for (const width of WIDTHS) {
  test(`fits ${String(width)} pixels: no sideways scroll, headings of two lines at most, no word past its paper`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    const { sideways, long, over } = await page.evaluate(async () => {
      await document.fonts.ready;
      const linesOf = (element: Element): DOMRect[] => {
        const text = document.createRange();
        text.selectNodeContents(element);
        return [...text.getClientRects()].filter((line) => line.width > 1);
      };
      return {
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        long: [...document.querySelectorAll('h1, h2, h3')]
          .filter((heading) => new Set(linesOf(heading).map(({ top }) => Math.round(top))).size > 2)
          .map((heading) => heading.textContent.trim()),
        over: [
          ...document.querySelectorAll('.slip, .itinerary-slip, .case-card, .numbers'),
        ].flatMap((paper) => {
          const edge = paper.getBoundingClientRect();
          return [...paper.querySelectorAll('p, h2, h3, li > span')]
            .filter((part) =>
              // A tilted slip's box is a few pixels wider than the slip.
              linesOf(part).some((line) => line.left < edge.left || line.right > edge.right),
            )
            .map((part) => part.textContent.trim());
        }),
      };
    });
    expect(sideways).toBe(0);
    expect(long).toEqual([]);
    expect(over).toEqual([]);
  });
}

for (const width of [...WIDTHS, 640, 959, 960]) {
  test(`the figures stand on one decimal point at ${String(width)} pixels, and a longer one still fits`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    // The counts grow: the second time the first figure has a digit more than it has today.
    for (const longer of [false, true]) {
      const { wholes, parts, sheet, figures, words } = await page
        .locator('.numbers')
        .evaluate(async (section, grown) => {
          await document.fonts.ready;
          const first = section.querySelector('.figure-whole');
          if (grown && first !== null) first.textContent = `8,${first.textContent.trim()}`;
          const boxes = (selector: string) =>
            [...section.querySelectorAll(selector)].map((element) => {
              const { left, right } = element.getBoundingClientRect();
              return { left, right, width: right - left };
            });
          const padding = Number.parseFloat(getComputedStyle(section).paddingLeft);
          const { left, right } = section.getBoundingClientRect();
          return {
            wholes: boxes('.figure-whole'),
            parts: boxes('.figure-part'),
            sheet: { left: left + padding, right: right - padding },
            figures: boxes('.figure-whole, .figure-part'),
            words: boxes('.figure-caption'),
          };
        }, longer);
      expect(wholes).toHaveLength(6);
      expect(parts).toHaveLength(1);
      const point = wholes[0]?.right ?? Number.NaN;
      for (const end of [...wholes.map(({ right }) => right), parts[0]?.left]) {
        expect(end).toBeCloseTo(point, 0);
      }
      for (const { left, right } of [...figures, ...words]) {
        expect(left).toBeGreaterThanOrEqual(sheet.left - 1);
        expect(right).toBeLessThanOrEqual(sheet.right + 1);
      }
      for (const { width: across } of words) expect(across).toBeGreaterThan(220);
    }
  });
}

test.describe('the deck', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('opens one card after another as the page scrolls, for two screens', async ({ page }) => {
    await page.goto('/');
    const held = await page
      .locator('.cases')
      .evaluate((section) => section.getBoundingClientRect().height / innerHeight - 1);
    expect(held).toBeCloseTo(2, 1);
    await holdAt(page, 0);
    expect(await readable(page)).toEqual(OPEN(0));
    for (const place of CASE_ORDER.keys()) {
      if (place > 0) await holdAt(page, place * 0.13 + 0.02);
      expect(await readable(page), String(place)).toEqual(OPEN(place));
      // The others are spines, each with its name.
      const names = await page
        .locator('.spine span')
        .evaluateAll((all) => all.map((name) => Number(getComputedStyle(name).opacity)));
      expect(names).toEqual(OPEN(place).map((open) => (open ? 0 : 1)));
    }
    await holdAt(page, 1);
    expect(await readable(page)).toEqual(OPEN(7));
  });

  for (const share of [0, 0.35, 0.5, 1]) {
    test(`shows whole the card the keyboard is on, wherever the page stands: ${String(share)}`, async ({
      page,
    }) => {
      await page.goto('/');
      await holdAt(page, share);
      // From the link before the deck, forwards through all eight, and back again.
      await page.locator('.itinerary-link').evaluate((link) => {
        (link as HTMLElement).focus({ preventScroll: true });
      });
      for (const place of CASE_ORDER.keys()) {
        await page.keyboard.press('Tab');
        await expect(linkOf(cards(page).nth(place))).toBeFocused();
        await expect.poll(() => readable(page), String(place)).toEqual(OPEN(place));
      }
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: 'All eight cases', exact: true })).toBeFocused();
      for (const place of [...CASE_ORDER.keys()].reverse()) {
        await page.keyboard.press('Shift+Tab');
        await expect.poll(() => readable(page), String(place)).toEqual(OPEN(place));
      }
    });
  }

  test('a click on a spine opens its card, and the keyboard and a screen reader pass it by', async ({
    page,
  }) => {
    await page.goto('/');
    await holdAt(page, 0);
    for (const place of [5, 2, 7]) {
      await page.locator('.spine').nth(place).click();
      await expect.poll(() => readable(page)).toEqual(OPEN(place));
    }
    for (const spine of await page.locator('.spine').all()) {
      await expect(spine).toHaveAttribute('tabindex', '-1');
      await expect(spine).toHaveAttribute('aria-hidden', 'true');
    }
  });

  test('fits the smallest window it folds in', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 672 });
    await page.goto('/');
    for (const place of CASE_ORDER.keys()) {
      await holdAt(page, place === 0 ? 0 : place * 0.13 + 0.02);
      expect(await readable(page), String(place)).toEqual(OPEN(place));
      for (const part of [page.locator('.cases-words'), page.locator('.cases-all')]) {
        await expect(part).toBeInViewport({ ratio: 1 });
      }
    }
  });

  const plain: [string, (page: Page) => Promise<void>][] = [
    ['with less motion asked for', (page) => page.emulateMedia({ reducedMotion: 'reduce' })],
    ['in print', (page) => page.emulateMedia({ media: 'print' })],
    ['in forced colours', (page) => page.emulateMedia({ forcedColors: 'active' })],
    ['on a phone', (page) => page.setViewportSize({ width: 390, height: 844 })],
    ['in a low window', (page) => page.setViewportSize({ width: 1440, height: 600 })],
  ];
  for (const [where, set] of plain) {
    test(`is a plain stack ${where}`, async ({ page }) => {
      await set(page);
      await page.goto('/');
      await expect(cards(page)).toHaveCount(8);
      const boxes = await cards(page).evaluateAll((all) =>
        all.map((card) => {
          const { top, bottom } = card.getBoundingClientRect();
          return { top, bottom };
        }),
      );
      for (const [place, { top }] of boxes.entries()) {
        if (place > 0) expect(top).toBeGreaterThanOrEqual(boxes[place - 1]?.bottom ?? 0);
      }
      await expect(page.locator('.spine:visible')).toHaveCount(0);
      const faint = await page
        .locator('.case-face > *')
        .evaluateAll((all) => all.filter((part) => getComputedStyle(part).opacity !== '1').length);
      expect(faint).toBe(0);
    });
  }
});

test('a picture of the whole page, taken without scrolling, shows every part where it belongs', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  // Within a paper everything stands as it does at rest: only whole papers and rows are moved.
  const inside = () =>
    page.evaluate(() =>
      ['.itinerary-slip', '.itinerary-drawn', '.numbers li', '.slip', '.runs-words'].flatMap(
        (piece) =>
          [...document.querySelectorAll(piece)].map((paper) => {
            const from = paper.getBoundingClientRect().top;
            return [...paper.querySelectorAll('p, h2, h3, li, figcaption')].map((part) =>
              Math.round(part.getBoundingClientRect().top - from),
            );
          }),
      ),
    );
  const before = await inside();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await inside()).toEqual(before);
  await page.emulateMedia({ reducedMotion: 'no-preference', media: 'print' });
  const moved = await page.evaluate(
    () =>
      document
        .getAnimations()
        .filter(({ timeline }) => timeline !== null && !(timeline instanceof DocumentTimeline))
        .length,
  );
  expect(moved).toBe(0);
});

test('nothing further down is animated where less motion is asked for', async ({ page }) => {
  const moving = () =>
    page.evaluate(
      () =>
        document
          .getAnimations()
          .filter(({ timeline }) => timeline !== null && !(timeline instanceof DocumentTimeline))
          .length,
    );
  await page.goto('/');
  expect(await moving()).toBeGreaterThan(16);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await moving()).toBe(0);
});

test('the Lab opens a slip’s run at its end, and shows what the slip prints', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  const run = slipRuns()[1];
  if (run === undefined) throw new Error('no second slip');
  await page.getByRole('link', { name: `Open run ${run.seed} in the Lab`, exact: true }).click();
  await expect(page.locator('#lab-seed')).toHaveText(run.seed, { timeout: 60_000 });
  await expect(page.locator('#lab-status')).toContainText(
    `${run.events.toLocaleString('en')} events`,
    { timeout: 60_000 },
  );
  await expect(page.locator('#lab-status')).toContainText(run.length);
  await expect(page.locator('.lab-checked')).toHaveText(
    new RegExp(`^\\s*${String(run.answered)}\\s+checked\\s*$`),
    { timeout: 60_000 },
  );
  // The replay came to the same fingerprint: the Lab would say here that it did not.
  await expect(page.locator('#lab-note')).toHaveText('');
});

test.describe('accessibility', () => {
  test.use({ bypassCSP: true });

  // site.spec.ts checks the page at rest at its top; here the deck stands open half way.
  test('the held deck has no detectable accessibility problem', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await holdAt(page, 0.41);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

  test('the page has no detectable accessibility problem on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
});
