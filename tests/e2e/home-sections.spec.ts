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

for (const width of [390, 768, 1440]) {
  test(`the figures stand on one decimal point at ${String(width)} pixels`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    const { wholes, parts } = await page.locator('.numbers').evaluate(async (section) => {
      await document.fonts.ready;
      const boxes = (selector: string) =>
        [...section.querySelectorAll(selector)].map((element) => element.getBoundingClientRect());
      return {
        wholes: boxes('.figure-whole').map(({ right }) => right),
        parts: boxes('.figure-part').map(({ left }) => left),
      };
    });
    expect(wholes).toHaveLength(6);
    expect(parts).toHaveLength(1);
    for (const end of [...wholes, ...parts]) expect(end).toBeCloseTo(wholes[0] ?? 0, 0);
  });
}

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

  test('the page has no detectable accessibility problem on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
});
