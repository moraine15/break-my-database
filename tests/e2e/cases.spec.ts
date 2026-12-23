import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { casePage } from '../../src/build/cases.ts';
import { CASE_ORDER, cases } from '../../src/content/cases.ts';
import { decodeRunLink } from '../../src/engine/record/link.ts';

// The page of the eight cases and the page of each. They are read without script: every test but
// the two that open the Lab could run with scripts turned off, and the first ones do. What a page
// must say is computed here again, a case at a time: each is one whole run.

const ADDRESSES = ['/cases', ...CASE_ORDER.map((bug) => `/cases/${bug}`)];

/** Presses Tab until the link of this name has the focus. */
async function tabToLink(page: Page, name: string): Promise<void> {
  const link = page.getByRole('main').getByRole('link', { name, exact: true });
  for (let presses = 0; presses < 30; presses += 1) {
    if (await link.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`"${name}" was not reached with Tab`);
}

/** The titles of the rows whose picture is there, and not see-through. */
async function seen(page: Page): Promise<string[]> {
  return page.locator('.index li').evaluateAll((rows) =>
    rows
      .filter((row) => {
        const picture = row.querySelector('.preview');
        if (picture === null) return false;
        const { display, opacity } = getComputedStyle(picture);
        return display !== 'none' && Number(opacity) > 0.99;
      })
      .map((row) => row.querySelector('h3')?.textContent.trim() ?? ''),
  );
}

test.describe('without script', () => {
  test.use({ javaScriptEnabled: false });

  test('/cases lists the eight in their two groups, each with its page and its verdict', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/cases');
    await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveText([
      'Five that break a rule',
      'Three only the checker sees',
    ]);
    const lists = page.getByRole('main').getByRole('list');
    await expect(lists.nth(0).getByRole('listitem')).toHaveCount(5);
    await expect(lists.nth(1).getByRole('listitem')).toHaveCount(3);
    for (const bug of CASE_ORDER) {
      const { told } = casePage(bug);
      const row = page.getByRole('main').getByRole('listitem').filter({ hasText: told.line });
      await expect(row.getByRole('link', { name: told.title, exact: true })).toHaveAttribute(
        'href',
        `/cases/${bug}`,
      );
    }
  });

  // What a screen reader reads down the page is the same beside the list and under its rows.
  for (const width of [390, 1440]) {
    test(`/cases is heard with each verdict once at ${String(width)} pixels, whatever is pointed at`, async ({
      page,
    }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/cases');
      const rows = CASE_ORDER.map((bug) => {
        const { told, said } = casePage(bug);
        // The snapshot writes every space as a plain one.
        const plain = said.replaceAll('\u00a0', ' ');
        return { title: told.title, heard: [told.title, told.line, plain] };
      });
      const heard = async (): Promise<string[]> =>
        (await page.getByRole('main').ariaSnapshot())
          .split('\n')
          .map((line) => line.replace(/^\s*- (?:link|paragraph|heading|text)?:? ?/, ''));
      for (const pointed of [null, 'Forget the vote', 'Apply twice']) {
        if (pointed !== null) {
          await page.getByRole('link', { name: pointed, exact: true }).hover();
        }
        const all = (await heard()).join('\n');
        for (const { heard: words } of rows) {
          for (const said of words) {
            // A title stands in its heading and in the link inside it.
            expect(all.split(said).length - 1, said).toBe(said === words[0] ? 2 : 1);
          }
        }
        await expect(page.getByRole('main').getByRole('img')).toHaveCount(0);
      }
    });
  }

  for (const [place, bug] of CASE_ORDER.entries()) {
    test(`/cases/${bug} tells its case from top to bottom`, async ({ page }) => {
      const { told, said, detail, strip, code, rest } = casePage(bug);
      await page.goto(`/cases/${bug}`);
      await expect(page.getByRole('main').getByRole('heading')).toHaveText([
        told.title,
        'What it lets happen',
        'The run that fails',
        'The difference in the code',
        'What the paper says',
        'What catches it',
      ]);

      // The picture, and over it the strip of a longer story, both described by the words beside.
      const pictures = page.getByRole('img');
      await expect(pictures).toHaveCount(strip === null ? 1 : 2);
      await expect(pictures.last()).toHaveAccessibleName(detail.title);
      await expect(pictures.last()).toHaveAccessibleDescription(told.caption);
      await expect(page.locator('.verdict')).toHaveText(said);

      // The run link holds this bug's run.
      const href = await page
        .getByRole('link', { name: 'Watch it fail in the Lab', exact: true })
        .getAttribute('href');
      const read = decodeRunLink((href ?? '').replace('/lab#r=', ''));
      if (!read.ok) throw new Error(read.reason);
      expect(read.link.description.plantedBug).toBe(bug);

      // Each piece of code, its lines as the source has them, the bug's marked with a word.
      const boxes = page.locator('pre');
      await expect(boxes).toHaveCount(code.length);
      for (const [at, { lines, href: source, file, from, to }] of code.entries()) {
        const box = boxes.nth(at);
        const changed = lines.filter((line) => line.changed).length;
        expect(((await box.textContent()) ?? '').replaceAll('Bug: ', '')).toBe(
          lines.map(({ text }) => `${text}\n`).join(''),
        );
        await expect(box.locator('mark').getByText('Bug: ')).toHaveCount(changed);
        await expect(
          page.getByRole('link', {
            name: `${file}, lines ${String(from)} to ${String(to)}`,
            exact: true,
          }),
        ).toHaveAttribute('href', source);
      }
      if (rest !== null) {
        await expect(page.getByRole('link', { name: rest.text, exact: true })).toHaveAttribute(
          'href',
          rest.href,
        );
      }

      // The way on: all eight, and the next one, the first after the last.
      const ways = page.getByRole('navigation', { name: 'Cases' });
      await expect(ways.getByRole('link', { name: 'All eight cases' })).toHaveAttribute(
        'href',
        '/cases',
      );
      const next = CASE_ORDER[(place + 1) % CASE_ORDER.length] ?? bug;
      await expect(
        ways.getByRole('link', { name: `Next: ${cases[next].title}`, exact: true }),
      ).toHaveAttribute('href', `/cases/${next}`);
    });
  }
});

test.describe('on a phone', () => {
  test.use({ bypassCSP: true, viewport: { width: 390, height: 844 }, hasTouch: true });

  // site.spec.ts checks every page at a desk's width; here the pictures are the other ones.
  for (const path of ADDRESSES) {
    test(`${path} has no detectable accessibility problem on a phone`, async ({ page }) => {
      await page.goto(path);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });
  }

  test('/cases shows each picture under its row', async ({ page }) => {
    // Measured at rest: the words rise a little as they come into view.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/cases');
    expect(await seen(page)).toHaveLength(8);
    for (const bug of CASE_ORDER) {
      const row = page.getByRole('main').getByRole('listitem').filter({ hasText: cases[bug].line });
      const [words, picture] = await Promise.all([
        row.locator('.index-row').boundingBox(),
        row.locator('svg:visible').boundingBox(),
      ]);
      expect(picture?.y ?? 0).toBeGreaterThanOrEqual((words?.y ?? 0) + (words?.height ?? 0));
      expect(picture?.width ?? 0).toBeGreaterThan(300);
    }
  });

  test('a case shows its tall picture, time running downward', async ({ page }) => {
    await page.goto('/cases/vote-for-anyone');
    const box = await page.getByRole('img').boundingBox();
    expect(box?.height ?? 0).toBeGreaterThan(box?.width ?? 0);
  });

  test('a long line of code scrolls inside its own box, by keyboard too', async ({ page }) => {
    await page.goto('/cases/vote-for-anyone');
    const box = page.getByRole('region', { name: /^src\/engine\/raft\/step\.ts, lines/ });
    expect(await box.evaluate((pre) => pre.scrollWidth - pre.clientWidth)).toBeGreaterThan(0);
    for (let presses = 0; presses < 20; presses += 1) {
      if (await box.evaluate((pre) => pre === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(box).toBeFocused();
    expect(await box.evaluate((pre) => getComputedStyle(pre).outlineStyle)).not.toBe('none');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => box.evaluate((pre) => pre.scrollLeft)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollLeft)).toBe(0);
  });
});

for (const width of [320, 390, 768, 1024, 1120, 1200, 1440, 1920]) {
  test(`the nine pages fit ${String(width)} pixels, with headings of two lines at most`, async ({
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

test.describe('the preview on /cases', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('shows one picture from the start, and that of the row the focus or the pointer is on', async ({
    page,
  }) => {
    await page.goto('/cases');
    await expect.poll(() => seen(page)).toEqual(['Vote for anyone']);

    await tabToLink(page, 'Forget the vote');
    await expect.poll(() => seen(page)).toEqual(['Forget the vote']);
    await page.keyboard.press('Tab');
    await expect.poll(() => seen(page)).toEqual(['Answer before saving']);

    // The pointer says more than a focus left behind.
    const frame = page.locator('.preview-frame:visible');
    // The one before it stays until its fade is over.
    await expect(frame).toHaveCount(1);
    const before = await frame.boundingBox();
    await page.getByRole('link', { name: 'Keep the wrong tail', exact: true }).hover();
    await expect.poll(() => seen(page)).toEqual(['Keep the wrong tail']);

    // One frame for all of them, which stays in view while the list goes by.
    await expect(frame).toHaveCount(1);
    expect((await frame.boundingBox())?.x).toBe(before?.x);
    await page.getByRole('link', { name: 'Apply twice', exact: true }).hover();
    await expect.poll(() => seen(page)).toEqual(['Apply twice']);
    await expect(frame).toHaveCount(1);
    await expect(frame.locator('svg:visible')).toBeInViewport({ ratio: 1 });
  });

  test('stays while the pointer goes from its row into the frame, over the picture, and back', async ({
    page,
  }) => {
    await page.goto('/cases');
    // The list is as long as its letters are wide: it is measured once they are there.
    await page.evaluate(() => document.fonts.ready);
    const link = page.getByRole('link', { name: 'Apply twice', exact: true });
    await link.hover();
    await expect.poll(() => seen(page)).toEqual(['Apply twice']);
    const frame = page.locator('.preview-frame:visible');
    await expect(frame).toHaveCount(1);
    const [words, box] = await Promise.all([link.boundingBox(), frame.boundingBox()]);
    if (words === null || box === null) throw new Error('nothing is shown');

    // Straight across from the row, then up over the drawing, beside the rows of other cases, and
    // down over the verdict.
    const level = words.y + words.height / 2;
    const middle = box.x + box.width / 2;
    await page.mouse.move(middle, level, { steps: 20 });
    for (const y of [level, box.y + 100, box.y + box.height - 60]) {
      await page.mouse.move(middle, y, { steps: 10 });
      // Longer than the fade: whatever would take its place has done so.
      await page.waitForTimeout(400);
      expect(await seen(page)).toEqual(['Apply twice']);
    }
    await page.mouse.move(middle, level, { steps: 10 });
    await page.mouse.move(words.x + 5, level, { steps: 20 });
    await page.waitForTimeout(400);
    expect(await seen(page)).toEqual(['Apply twice']);

    // Another row takes over at once, and the picture that fades does not take the pointer back.
    await page.getByRole('link', { name: 'Trust the clock', exact: true }).hover();
    await expect.poll(() => seen(page)).toEqual(['Trust the clock']);
  });

  test('follows a focus that moves by keyboard while the pointer rests in the frame', async ({
    page,
  }) => {
    await page.goto('/cases');
    const frame = page.locator('.preview-frame:visible');
    const box = await frame.boundingBox();
    if (box === null) throw new Error('nothing is shown');
    await page.mouse.move(box.x + box.width / 2, box.y + 60);
    await expect.poll(() => seen(page)).toEqual(['Vote for anyone']);

    await tabToLink(page, 'Count old terms');
    await expect.poll(() => seen(page)).toEqual(['Count old terms']);
    await page.keyboard.press('Tab');
    await expect.poll(() => seen(page)).toEqual(['Forget the vote']);
    await page.waitForTimeout(400);
    expect(await seen(page)).toEqual(['Forget the vote']);

    // A row that is itself pointed at says more than the focus.
    await page.getByRole('link', { name: 'Vote for anyone', exact: true }).hover();
    await expect.poll(() => seen(page)).toEqual(['Vote for anyone']);
  });

  for (const forcedColors of ['none', 'active'] as const) {
    test(`says in its frame which case it shows, with forced colours ${forcedColors}`, async ({
      page,
    }) => {
      await page.emulateMedia({ forcedColors });
      await page.goto('/cases');
      const title = page.locator('.preview-title:visible');
      const drawing = page.locator('.preview-wide:visible');
      const says = async (name: string) => {
        await expect(title).toHaveText([name]);
        const [words, picture] = await Promise.all([title.boundingBox(), drawing.boundingBox()]);
        expect((words?.y ?? Infinity) + (words?.height ?? 0)).toBeLessThanOrEqual(picture?.y ?? 0);
      };
      await says('Vote for anyone');
      await tabToLink(page, 'Forget the vote');
      await says('Forget the vote');
      await page.getByRole('link', { name: 'Trust the clock', exact: true }).hover();
      await says('Trust the clock');
    });
  }

  test('crossfades in 240 ms, and at once where less motion is asked for', async ({ page }) => {
    const fade = (): Promise<string> =>
      page
        .locator('.preview')
        .first()
        .evaluate((picture) => {
          const { transitionProperty, transitionDuration } = getComputedStyle(picture);
          return transitionProperty === 'none' ? 'none' : (transitionDuration.split(', ')[0] ?? '');
        });
    await page.goto('/cases');
    expect(await fade()).toBe('0.24s');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await fade()).toBe('none');
  });
});

// One link of each kind: a broken rule, and a failure that only the checker sees.
for (const bug of ['forget-the-vote', 'trust-the-clock'] as const) {
  test(`the Lab opens ${bug} paused before it fails, and Play runs into the failure`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const { said, link } = casePage(bug);
    await page.goto(`/cases/${bug}`);
    await page.getByRole('link', { name: 'Watch it fail in the Lab', exact: true }).click();
    const status = page.locator('#lab-status');
    await expect(status).toContainText(
      new RegExp(`paused at .* ${link.events.toLocaleString('en')} events`),
      { timeout: 60_000 },
    );
    await expect(page.locator('#lab-verdict')).toHaveText('No rule broken so far');
    // The run is the one the build computed: the Lab would say here that it is not.
    await expect(page.locator('#lab-note')).toHaveText('');

    await page.getByRole('combobox', { name: 'Speed' }).selectOption('full');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect(page.locator('#lab-note')).toHaveText('Paused: the run has just failed.', {
      timeout: 60_000,
    });
    await expect(status).toContainText('paused at');
    // The page's failure, in the very words of the page.
    await expect(page.locator('#lab-announce')).toContainText(said);
  });
}

// As wide as the words of a sheet of A4 and of Letter.
for (const width of [718, 740]) {
  test(`on paper every line of the code is whole, and the bug’s lines are marked, at ${String(width)} pixels`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ media: 'print' });
    let marks = 0;
    for (const bug of CASE_ORDER) {
      await page.goto(`/cases/${bug}`);
      // The sheet is about 1,000 pixels high: the picture across it fits, the one down it does not.
      const picture = page.locator('.run-pictures svg:visible').last();
      await expect(picture).toHaveClass(/trace-picture--wide/);
      expect((await picture.boundingBox())?.height ?? Infinity).toBeLessThan(500);
      const pieces = await page.locator('.code').evaluateAll((all) =>
        all.map((piece) => {
          const edge = piece.getBoundingClientRect().right;
          const text = document.createRange();
          return {
            past: [...piece.querySelectorAll('.code-same, .code-bug')].filter((lines) => {
              text.selectNodeContents(lines);
              return [...text.getClientRects()].some(({ right }) => right > edge);
            }).length,
            // A printer leaves the block of ink out: the mark on paper is a bar beside the lines.
            marks: [...piece.querySelectorAll('.code-bug')].map((lines) => {
              const { borderLeftWidth, borderLeftStyle, clipPath } = getComputedStyle(lines);
              return `${borderLeftWidth} ${borderLeftStyle} ${clipPath}`;
            }),
          };
        }),
      );
      expect(
        pieces.map(({ past }) => past),
        bug,
      ).toEqual(pieces.map(() => 0));
      for (const mark of pieces.flatMap((piece) => piece.marks)) {
        expect(mark, bug).toBe('6px solid none');
        marks += 1;
      }
    }
    expect(marks).toBeGreaterThanOrEqual(CASE_ORDER.length);
  });
}
