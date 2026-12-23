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
/** The text spacing that WCAG 1.4.12 asks a page to bear. */
const WIDE_SPACING =
  '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';
/** One page of every kind the site has. */
const KINDS = [
  '/',
  '/lab',
  '/cases',
  '/cases/trust-the-clock',
  '/method',
  '/colophon',
  '/no-such-page',
];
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

/** Waits until the cards stand still: the scroll says which is open, and they then take their time. */
const settled = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    for (;;) {
      // Two frames: one for the scroll to be heard, one for the cards to start.
      await frame();
      await frame();
      const moving = document.getAnimations().filter((each) => each instanceof CSSTransition);
      if (moving.length === 0) return;
      await Promise.allSettled(moving.map(({ finished }) => finished));
    }
  });

/**
 * Scrolls to a share of the way the deck is held for: 0 where it is caught, 1 where it is let go.
 */
async function holdAt(page: Page, share: number): Promise<void> {
  await page.evaluate((part) => {
    const hold = document.querySelector('.deck-hold');
    const stage = document.querySelector('.deck-stage');
    if (hold === null || stage === null) throw new Error('no deck');
    const from = Number.parseFloat(getComputedStyle(stage).top);
    const way = hold.getBoundingClientRect().height - stage.getBoundingClientRect().height;
    const top = scrollY + hold.getBoundingClientRect().top - from + part * way;
    scrollTo({ top, behavior: 'instant' });
  }, share);
  await settled(page);
}

/** How far through its hold the deck is, as `holdAt` counts it. */
const held = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const hold = document.querySelector('.deck-hold')?.getBoundingClientRect();
    const stage = document.querySelector('.deck-stage');
    if (hold === undefined || stage === null) throw new Error('no deck');
    const from = Number.parseFloat(getComputedStyle(stage).top);
    return (from - hold.top) / (hold.height - stage.getBoundingClientRect().height);
  });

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
/** The card that lies open at a share of the hold: each has an eighth of it. */
const turnAt = (share: number): number => Math.min(7, Math.floor(share * 8));
/** The share at which a card lies open, half way through its turn. */
const stopOf = (place: number): number => (place + 0.5) / 8;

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
    const way = await page
      .locator('.deck-stops')
      .evaluate((stops) => stops.getBoundingClientRect().height / innerHeight);
    expect(way).toBeCloseTo(2, 1);
    for (const place of CASE_ORDER.keys()) {
      await holdAt(page, stopOf(place));
      expect(await readable(page), String(place)).toEqual(OPEN(place));
      // The others are spines, each with its name.
      const names = await page
        .locator('.spine span')
        .evaluateAll((all) => all.map((name) => Number(getComputedStyle(name).opacity)));
      expect(names).toEqual(OPEN(place).map((open) => (open ? 0 : 1)));
    }
  });

  test('has one card open, with all its words, wherever the page comes to rest', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.goto('/');
    // Every fortieth of the way, the two edges and what lies just beside each turn included.
    for (let step = 0; step <= 40; step += 1) {
      const share = step / 40 + (step % 5 === 0 && step < 40 ? 0.002 : 0);
      await holdAt(page, share);
      expect(await readable(page), String(share)).toEqual(OPEN(turnAt(share)));
    }
    // The page scrolls smoothly: it is at rest once its place is the same twice.
    const atRest = async (): Promise<number> => {
      let place = -1;
      await expect
        .poll(async () => {
          const last = place;
          place = await held(page);
          return place === last;
        })
        .toBe(true);
      return place;
    };
    // Where Page Down stops, from the start of the hold until the deck is let go.
    await holdAt(page, 0);
    let stops = 0;
    for (let presses = 0; presses < 4; presses += 1) {
      await page.keyboard.press('PageDown');
      const before = await atRest();
      await settled(page);
      if (before > 1) break;
      stops += 1;
      expect(await readable(page), `Page Down to ${String(before)}`).toEqual(OPEN(turnAt(before)));
    }
    expect(stops).toBe(2);
    // And after each step of a wheel.
    await holdAt(page, 0);
    await page.mouse.move(700, 450);
    for (let turns = 0; turns < 17; turns += 1) {
      // The wheel scrolls smoothly too, and the browser says when that is over.
      const over = page.evaluate(
        () =>
          new Promise((done) => {
            document.addEventListener(
              'scrollend',
              () => {
                done(null);
              },
              { once: true },
            );
          }),
      );
      await page.mouse.wheel(0, 100);
      await over;
      await settled(page);
      const now = await held(page);
      expect(await readable(page), `the wheel at ${String(now)}`).toEqual(OPEN(turnAt(now)));
    }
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

  // A reader may set the letters wider and the lines further apart (WCAG 1.4.12). The smallest
  // window the deck folds in, and two larger ones.
  for (const [width, height] of [
    [1280, 672],
    [1280, 720],
    [1440, 900],
  ] as const) {
    for (const spaced of [false, true]) {
      test(`is held whole at ${String(width)} by ${String(height)}${spaced ? ' with wide text spacing' : ''}`, async ({
        browser,
      }) => {
        // The policy refuses a style that is no part of the site; a reader's own is not asked.
        const context = await browser.newContext({ bypassCSP: true, viewport: { width, height } });
        const page = await context.newPage();
        await page.goto('/');
        if (spaced) await page.addStyleTag({ content: WIDE_SPACING });
        await page.evaluate(() => document.fonts.ready);
        await expect(page.locator('.spine:visible')).toHaveCount(8);
        for (const place of CASE_ORDER.keys()) {
          await holdAt(page, stopOf(place));
          expect(await readable(page), String(place)).toEqual(OPEN(place));
          for (const part of [linkOf(cards(page).nth(place)), page.locator('.deck-stage')]) {
            // All of it, but for what the browser rounds.
            await expect(part).toBeInViewport({ ratio: 0.999 });
          }
        }
        // The heading is no part of what is held: it stands over the deck, whole, and goes by.
        const { words, stage } = await page.evaluate(() => {
          const box = (selector: string) => {
            const { top, bottom } =
              document.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
            return { top: top + scrollY, bottom: bottom + scrollY };
          };
          scrollTo({ top: 0, behavior: 'instant' });
          return {
            words: ['.cases h2', '.cases-words p'].map(box),
            stage: { ...box('.deck-stage'), above: box('.itinerary').bottom },
          };
        });
        for (const { top, bottom } of words) {
          expect(top).toBeGreaterThan(stage.above);
          expect(bottom).toBeLessThan(stage.top);
        }
        await context.close();
      });
    }
  }

  const plain: [string, (page: Page) => Promise<void>][] = [
    ['with less motion asked for', (page) => page.emulateMedia({ reducedMotion: 'reduce' })],
    ['in print', (page) => page.emulateMedia({ media: 'print' })],
    ['in forced colours', (page) => page.emulateMedia({ forcedColors: 'active' })],
    ['on a phone', (page) => page.setViewportSize({ width: 390, height: 844 })],
    ['in a low window', (page) => page.setViewportSize({ width: 1440, height: 600 })],
    ['in a narrower one', (page) => page.setViewportSize({ width: 1200, height: 900 })],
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

test('with the text spacing of WCAG 1.4.12 no word is cut and nothing runs off the page', async ({
  browser,
}) => {
  // The policy refuses a style that is no part of the site; a reader's own is not asked.
  const context = await browser.newContext({ bypassCSP: true });
  const page = await context.newPage();
  await page.goto('/');
  await page.addStyleTag({ content: WIDE_SPACING });
  await page.evaluate(() => document.fonts.ready);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    const { sideways, cut } = await page.evaluate(() => ({
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cut: [
        ...document.querySelectorAll(
          '.slip p, .itinerary-slip p, .itinerary-slip li > span, .figure > :not(.unseen), .figure-caption, .case-face > *, .card-back p, .card-back a',
        ),
      ]
        .filter((part) => {
          const paper = part.closest('.slip, .itinerary-slip, .numbers, .case-card, .card-back');
          const edge = paper?.getBoundingClientRect() ?? new DOMRect();
          const text = document.createRange();
          text.selectNodeContents(part);
          const words = text.getBoundingClientRect();
          return words.left < edge.left - 1 || words.right > edge.right + 1;
        })
        .map((part) => part.textContent.trim()),
    }));
    expect(sideways, String(width)).toBeLessThanOrEqual(0);
    expect(cut, String(width)).toEqual([]);
  }
  await context.close();
});

// As wide as the words of a sheet of A4 and of Letter, and as a desk's window and a phone's.
for (const width of [718, 740, 1440, 390]) {
  test(`on paper every word is in the ink, and none lies on a picture without a white ground, at ${String(width)} pixels`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ media: 'print' });
    let onPictures = 0;
    for (const path of KINDS) {
      await page.goto(path);
      const { colours, unread, on, moved } = await page.evaluate(async () => {
        await document.fonts.ready;
        const styles = [...document.body.querySelectorAll('*')]
          .filter((element) => element.closest('svg') === null)
          .map((element) => getComputedStyle(element).color);
        const pictures = [...document.querySelectorAll('img')].map((picture) =>
          picture.getBoundingClientRect(),
        );
        /** The first ground under a word, going up to what holds the picture too. */
        const groundOf = (element: Element): string => {
          for (let each: Element | null = element; each !== null; each = each.parentElement) {
            const { backgroundColor } = getComputedStyle(each);
            if (backgroundColor !== 'rgba(0, 0, 0, 0)') return backgroundColor;
          }
          return 'none';
        };
        const bare: string[] = [];
        let lying = 0;
        const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let word = words.nextNode(); word !== null; word = words.nextNode()) {
          const holder = word.parentElement;
          if (holder === null || word.nodeValue?.trim() === '' || holder.closest('svg') !== null) {
            continue;
          }
          const text = document.createRange();
          text.selectNodeContents(word);
          const covers = [...text.getClientRects()].some((line) =>
            pictures.some(
              (picture) =>
                line.width > 1 &&
                line.left < picture.right &&
                line.right > picture.left &&
                line.top < picture.bottom &&
                line.bottom > picture.top,
            ),
          );
          if (!covers) continue;
          lying += 1;
          if (groundOf(holder) !== 'rgb(255, 255, 255)') bare.push(word.nodeValue?.trim() ?? '');
        }
        // A piece half way into the page would be printed over its neighbour.
        const moved = document
          .getAnimations()
          .filter(({ timeline }) => timeline !== null && !(timeline instanceof DocumentTimeline));
        return { colours: [...new Set(styles)], unread: bare, on: lying, moved: moved.length };
      });
      onPictures += on;
      expect(colours, path).toEqual(['rgb(6, 43, 138)']);
      expect(unread, path).toEqual([]);
      expect(moved, path).toBe(0);
    }
    // The slips and the words beside them do lie on the photograph.
    expect(onPictures).toBeGreaterThan(20);
  });
}

// With a reader's own wider letters (WCAG 1.4.12). A letter is not as wide on every machine, so the
// words keep a few pixels from the window's edge.
for (const width of [320, 390, 768]) {
  test(`every kind of page fits ${String(width)} pixels with wide text spacing, to within six of the edge`, async ({
    browser,
  }) => {
    // The policy refuses a style that is no part of the site; a reader's own is not asked.
    const context = await browser.newContext({
      bypassCSP: true,
      reducedMotion: 'reduce',
      viewport: { width, height: 900 },
    });
    const page = await context.newPage();
    for (const path of KINDS) {
      await page.goto(path);
      await page.addStyleTag({ content: WIDE_SPACING });
      const { sideways, close } = await page.evaluate(async () => {
        await document.fonts.ready;
        const edge = document.documentElement.clientWidth;
        const cut = (element: Element | null): boolean => {
          for (
            let each = element;
            each !== null && each !== document.body;
            each = each.parentElement
          ) {
            const { overflowX, clipPath } = getComputedStyle(each);
            // A box that scrolls by itself, a drawing, and words for a screen reader alone.
            if (overflowX !== 'visible' || clipPath === 'inset(50%)' || each.tagName === 'svg') {
              return true;
            }
          }
          return false;
        };
        const near: string[] = [];
        const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let word = words.nextNode(); word !== null; word = words.nextNode()) {
          if (word.nodeValue?.trim() === '' || cut(word.parentElement)) continue;
          const text = document.createRange();
          text.selectNodeContents(word);
          const lines = [...text.getClientRects()];
          if (lines.some((line) => line.width > 1 && line.right > edge - 6)) {
            near.push(word.nodeValue?.trim() ?? '');
          }
        }
        return { sideways: document.documentElement.scrollWidth - edge, close: near };
      });
      expect(sideways, path).toBeLessThanOrEqual(0);
      expect(close, path).toEqual([]);
    }
    await context.close();
  });
}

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
    await holdAt(page, stopOf(3));
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

  test('the page has no detectable accessibility problem on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
});
