import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { packageRows } from '../../src/build/colophon.ts';
import { recordedPicture, workedHistory } from '../../src/build/method.ts';
import { cases } from '../../src/content/cases.ts';
import { credits } from '../../src/content/credits.ts';
import { site } from '../../src/site.config.ts';

// The two pages that are read from top to bottom. site.spec.ts checks every page of the site under
// the real policy, and for accessibility at a desk's width; here is what these two hold, how they
// stand at each width, and the one table by keyboard. Neither page has a script.

const ADDRESSES = ['/method', '/colophon'];

/** Presses Tab until this element has the focus. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let presses = 0; presses < 60; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('it was not reached with Tab');
}

test.describe('without script', () => {
  test.use({ javaScriptEnabled: false });

  test('/method follows a run from its seed to its limits', async ({ page }) => {
    await page.goto('/method');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'How a Raft run is made and checked',
    );
    await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveText([
      'One seed, one run',
      'A trace reads like a timetable',
      'Messages between servers',
      'Five rules and one checker',
      'What random faults miss',
      'What each test layer proves',
      'What it leaves out',
    ]);
    for (const bug of ['forget-the-vote', 'trust-the-clock', 'count-old-terms'] as const) {
      await expect(page.getByRole('link', { name: cases[bug].title, exact: true })).toHaveAttribute(
        'href',
        `/cases/${bug}`,
      );
    }
  });

  test('/method shows the timetable, the trace beside it and the switchboard, each described', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/method');
    const run = recordedPicture();
    const timetable = page.getByRole('img', { name: credits.trainSchedule.alt, exact: true });
    const trace = page.getByRole('img', { name: run.title, exact: true });
    const switchboard = page.getByRole('img', { name: credits.switchboard.alt, exact: true });
    await expect(page.getByRole('img')).toHaveCount(3);
    await expect(trace).toHaveAccessibleDescription(
      `Run ${run.seed}. ${run.said} Heartbeats that carry no entries are left out.`,
    );
    await expect(page.getByRole('list', { name: 'Key' }).getByRole('listitem')).toHaveCount(7);
    await expect(
      page.getByRole('link', { name: 'Open this run in the Lab', exact: true }),
    ).toHaveAttribute('href', run.href);
    for (const { credit } of [credits.trainSchedule, credits.switchboard]) {
      await expect(page.locator('figcaption').filter({ hasText: credit })).toHaveCount(1);
    }
    await expect(switchboard).toHaveCount(1);

    // The same kind of drawing: side by side, about as wide as each other, starting level.
    const [first, second] = [await timetable.boundingBox(), await trace.boundingBox()];
    if (first === null || second === null) throw new Error('a drawing is not shown');
    expect(first.width).toBeGreaterThan(600);
    expect(Math.abs(first.width - second.width)).toBeLessThan(10);
    expect(Math.abs(first.y - second.y)).toBeLessThan(10);
    expect(second.x).toBeGreaterThan(first.x + first.width);
  });

  test('/method tells the worked history in a table with headers', async ({ page }) => {
    await page.goto('/method');
    const { rows, sentence } = workedHistory();
    const table = page.getByRole('table', { name: /^Four operations on key z/ });
    await expect(table.getByRole('columnheader')).toHaveText([
      'Client',
      'Asked at',
      'Operation',
      'Answered at',
      'Answer',
    ]);
    await expect(table.getByRole('rowheader')).toHaveText(rows.map(({ client }) => client));
    await expect(table.getByRole('cell')).toHaveText(
      rows.flatMap(({ asked, operation, answered, answer }) => [
        `${asked} s`,
        operation,
        `${answered} s`,
        answer,
      ]),
    );
    await expect(page.locator('blockquote')).toHaveText(sentence);
  });

  test('/colophon tells who made the site, of what, and how it is held to its limits', async ({
    page,
  }) => {
    await page.goto('/colophon');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Colophon');
    await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveText([
      'What it is built with',
      'Response headers',
      'Tested on every change',
      'Typefaces',
      'Pictures',
      'Measured at launch',
      'Report a security problem',
    ]);
    const main = page.getByRole('main');
    for (const [name, address] of [
      [site.author.name, site.author.url],
      ['moraine15', site.author.github],
      ['in the open', site.repository],
      ['GitHub’s form for this repository', `${site.repository}/security/advisories/new`],
    ] as const) {
      await expect(main.getByRole('link', { name, exact: true })).toHaveAttribute('href', address);
    }
  });

  test('/colophon has its two lists, whole, each fact with the name it is of', async ({ page }) => {
    await page.goto('/colophon');
    const packages = packageRows(readFileSync('package.json', 'utf8'));
    await expect(page.locator('.packing dt')).toHaveText(packages.map(({ name }) => name));
    await expect(page.locator('.packing dd')).toHaveText(packages.map(({ why }) => why));

    // The preview server sends these too: what the page prints is what the page came with.
    const sent = (await page.request.get('/colophon')).headers();
    const item = page.locator('.headers .facts > div').filter({ hasText: 'Permissions-Policy' });
    await expect(item.locator('dt')).toHaveText('Permissions-Policy');
    await expect(item.locator('dd').first()).toHaveText(sent['permissions-policy'] ?? '');
  });

  for (const [path, list, heads] of [
    ['/colophon', '.headers', ['Header', 'Value', 'What it does']],
    ['/method', '.layers', ['Layer', 'What it proves', 'Tests']],
  ] as const) {
    test(`the list of ${path} stands in columns under their heads on a wide screen, and only there`, async ({
      page,
    }) => {
      await page.goto(path);
      const words = page.locator(`${list} .facts-heads span`);
      await expect(words).toHaveText([...heads]);
      const items = page.locator(`${list} .facts > div`);
      const lefts = () =>
        page.locator(list).evaluate((box) => ({
          heads: [...box.querySelectorAll('.facts-heads span')].map((head) =>
            Math.round(head.getBoundingClientRect().left),
          ),
          facts: [...box.querySelectorAll('.facts > div')].map((item) =>
            [...item.children].map((fact) => Math.round(fact.getBoundingClientRect().left)),
          ),
        }));
      for (const width of [1024, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        const at = await lefts();
        expect(new Set(at.heads).size).toBe(3);
        expect(at.facts).toEqual(at.facts.map(() => at.heads));
      }
      for (const width of [390, 768, 1023]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(words.first()).toBeHidden();
        const name = await items.first().locator('dt').boundingBox();
        const says = await items.first().locator('dd').first().boundingBox();
        expect(says?.y ?? 0).toBeGreaterThanOrEqual((name?.y ?? 0) + (name?.height ?? 0));
      }
    });
  }

  test('/method says beside each number of tests what it counts, to who cannot see the heads', async ({
    page,
  }) => {
    await page.goto('/method');
    const counts = page.locator('.layers .count');
    await expect(counts).toHaveCount(13);
    for (const text of await counts.allTextContents())
      expect(text).toMatch(/^\s*[\d,]+\s+tests?\s*$/);
    await expect(page.locator('.layers .facts-heads')).toHaveAttribute('aria-hidden', 'true');
  });

  test('the licence of each typeface is served as text', async ({ page }) => {
    await page.goto('/colophon');
    for (const [name, project] of [
      ['Besley', 'The Besley Project Authors'],
      ['Libre Franklin', 'The Libre Franklin Project Authors'],
    ] as const) {
      const href = await page.getByRole('link', { name, exact: true }).getAttribute('href');
      const response = await page.request.get(href ?? '');
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toBe('text/plain; charset=utf-8');
      expect(await response.text()).toContain(project);
      expect(await response.text()).toContain('SIL OPEN FONT LICENSE Version 1.1');
    }
  });
});

test.describe('on a phone', () => {
  test.use({ bypassCSP: true, viewport: { width: 390, height: 844 }, hasTouch: true });

  for (const path of ADDRESSES) {
    test(`${path} has no detectable accessibility problem on a phone`, async ({ page }) => {
      await page.goto(path);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });
  }

  test('/method shows the trace under the timetable, time running downward', async ({ page }) => {
    await page.goto('/method');
    const timetable = await page
      .getByRole('img', { name: credits.trainSchedule.alt })
      .boundingBox();
    const trace = await page.getByRole('img', { name: /^The trace of run/ }).boundingBox();
    if (timetable === null || trace === null) throw new Error('a drawing is not shown');
    expect(trace.y).toBeGreaterThan(timetable.y + timetable.height);
    expect(trace.height).toBeGreaterThan(trace.width);
  });

  test('/method says that the trace is turned where it is, and only there', async ({ page }) => {
    await page.goto('/method');
    const turned = page.getByText('On a narrow screen the trace is turned');
    const tall = page.locator('.timetable-tall');
    for (const [width, shown] of [
      [390, true],
      [767, true],
      [768, false],
      [1440, false],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await expect(turned).toBeVisible({ visible: shown });
      await expect(tall).toBeVisible({ visible: shown });
    }
  });

  test('/colophon breaks a long value inside its item', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto('/colophon');
    const facts = page.locator('.headers dd');
    await expect(facts).toHaveCount(18);
    const over = await facts.evaluateAll(
      (all) => all.filter((fact) => fact.scrollWidth > fact.clientWidth).length,
    );
    expect(over).toBe(0);
  });

  test('/method scrolls the worked history inside its own box, by keyboard too', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto('/method');
    const box = page.getByRole('region', { name: /^Four operations on key z/ });
    expect(await box.evaluate((each) => each.scrollWidth - each.clientWidth)).toBeGreaterThan(0);
    await tabTo(page, box);
    expect(await box.evaluate((each) => getComputedStyle(each).outlineStyle)).not.toBe('none');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => box.evaluate((each) => each.scrollLeft)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollLeft)).toBe(0);
  });
});

for (const width of [320, 390, 640, 768, 1024, 1120, 1200, 1440, 1920]) {
  test(`the pages to read fit ${String(width)} pixels, with headings of two lines at most`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ADDRESSES) {
      await page.goto(path);
      const { scroll, view, long } = await page.evaluate(async () => {
        await document.fonts.ready;
        return {
          scroll: document.documentElement.scrollWidth,
          view: document.documentElement.clientWidth,
          // By the text itself: a heading beside other words is as tall as they are.
          long: [...document.querySelectorAll('h1, h2, h3')]
            .filter((heading) => {
              const text = document.createRange();
              text.selectNodeContents(heading);
              const tops = [...text.getClientRects()].map(({ top }) => Math.round(top));
              return new Set(tops).size > 2;
            })
            .map((heading) => heading.textContent.trim()),
        };
      });
      expect(scroll, path).toBeLessThanOrEqual(view);
      expect(long, path).toEqual([]);
    }
  });
}
