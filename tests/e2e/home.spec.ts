import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { decodeRunLink } from '../../src/engine/record/link.ts';

// The home page's live first screen, under the real content policy: the still picture gives way to
// a run that plays, "Break it" cuts off its leader, and whatever goes wrong leaves the page as it
// was built.

const STILL_ID = '9C41-07E2';
const ID = /^[0-9A-F]{4}-[0-9A-F]{4}$/;
const LEADS = /^n[1-5] leads term \d+\.$/;
const CUT = /^n[1-5] was cut off at \d+\.\d\d\u00a0s\./;
const WON =
  /^(n[1-5]) was cut off at \d+\.\d\d\u00a0s\. \d+\.\d\d\u00a0s later (n[1-5]) won term \d+(; \d operations? waited for a leader in between)?\.$/;
const NO_MAJORITY =
  'Three of the five servers are cut off now: the two left cannot elect a leader, so no more operations can be carried out.';
// Elections take 0.15 to 0.3 s of the run as a rule and two or three tries at times: 20 times
// that at 1/20 speed.
const AN_ELECTION = 40_000;

/**
 * Wraps `Worker` in the page, so that a test can read what passes between the page and its worker:
 * the run's time and whether it plays, and what the page asked for. With `__speed` every run plays
 * at that speed; with `__silence` the first worker is not heard any more; with `__refuse` no later
 * one starts, as one whose file will not load.
 */
const WATCH_WORKER = `
(() => {
  const Real = window.Worker;
  let made = 0;
  window.__asked = [];
  window.__state = null;
  window.Worker = function (url, options) {
    made += 1;
    if (made > 1 && window.__refuse) {
      const fake = new EventTarget();
      fake.postMessage = () => {};
      fake.terminate = () => {};
      setTimeout(() => fake.dispatchEvent(new Event('error')), 0);
      return fake;
    }
    const first = made === 1;
    const worker = new Real(url, options);
    const post = worker.postMessage.bind(worker);
    worker.postMessage = (message) => {
      if (message.kind !== 'ping') window.__asked.push(message.kind);
      post(message.kind === 'play' && window.__speed ? { ...message, speed: window.__speed } : message);
    };
    const add = worker.addEventListener.bind(worker);
    worker.addEventListener = (type, listener) =>
      add(type, type !== 'message' ? listener : (event) => {
        if (first && window.__silence) return;
        if (event.data.kind === 'state') window.__state = event.data;
        listener(event);
      });
    return worker;
  };
})();
`;

interface Watched {
  __asked: string[];
  __state: { now: number; playing: boolean; events: number } | null;
  __speed?: string;
  __silence?: boolean;
  __refuse?: boolean;
}

/** The run's time, in microseconds. */
const now = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as Watched).__state?.now ?? -1);
const plays = (page: Page): Promise<boolean> =>
  page.evaluate(() => (window as unknown as Watched).__state?.playing ?? false);

const said = async (page: Page): Promise<string> =>
  ((await page.locator('#trace-caption').textContent()) ?? '').trim();

const canvas = (page: Page) => page.locator('canvas.trace-live');
const breakIt = (page: Page) => page.getByRole('button', { name: 'Break it', exact: true });
const pause = (page: Page) => page.getByRole('button', { name: 'Pause', exact: true });
const play = (page: Page) => page.getByRole('button', { name: 'Play', exact: true });
const toLab = (page: Page) => page.getByRole('link', { name: 'Open this run in the Lab' });

/** The canvas's pixels, as one number for each eighth of its width: what is drawn, and where. */
const ink = (page: Page): Promise<number[]> =>
  canvas(page).evaluate((element: HTMLCanvasElement) => {
    const copy = document.createElement('canvas');
    copy.width = element.width;
    copy.height = element.height;
    const context = copy.getContext('2d', { willReadFrequently: true });
    const parts = Array.from({ length: 8 }, () => 0);
    if (context === null || element.width === 0) return parts;
    context.drawImage(element, 0, 0);
    const { data } = context.getImageData(0, 0, copy.width, copy.height);
    for (let place = 3; place < data.length; place += 4) {
      const across = ((place - 3) / 4) % copy.width;
      const part = Math.floor((across * 8) / copy.width);
      parts[part] = (parts[part] ?? 0) + (data[place] ?? 0);
    }
    return parts;
  });

function problemsOf(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
  return problems;
}

async function liveHome(page: Page): Promise<void> {
  await page.addInitScript(WATCH_WORKER);
  await page.goto('/');
  await expect(canvas(page)).toBeVisible({ timeout: 5_000 });
}

/** The page as it was built: the still picture, its words and the link. */
async function expectStill(page: Page): Promise<void> {
  await expect(page.locator('#run-id')).toHaveText(STILL_ID);
  await expect(page.locator('svg.trace-picture:visible')).toHaveCount(1);
  await expect(page.locator('#trace-caption')).toHaveText(/ later n[1-5] won term 2; /);
  await expect(page.locator('#trace-caption')).not.toHaveAttribute('aria-live');
  await expect(page.locator('canvas')).toHaveCount(0);
  await expect(page.locator('#run-pause')).toBeHidden();
  await expect(page.locator('#to-lab')).toBeHidden();
}

test('the still picture gives way to a fresh run that plays, within five seconds', async ({
  page,
}) => {
  const problems = problemsOf(page);
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(new URL(worker.url()).pathname));
  await liveHome(page);

  const id = page.locator('#run-id');
  await expect(id).toHaveText(ID);
  await expect(id).not.toHaveText(STILL_ID);
  await expect(page.locator('svg.trace-picture:visible')).toHaveCount(0);
  await expect(page.getByRole('img', { name: /^The trace of run/ })).toHaveCount(1);
  await expect(canvas(page)).toHaveAccessibleName(
    `The trace of run ${(await id.textContent()) ?? ''} as it runs`,
  );
  await expect(page.locator('#trace-caption')).toHaveText(LEADS);
  await expect(canvas(page)).toHaveAccessibleDescription(LEADS);
  // It is full from the start: its first eighth is drawn, and so is its last.
  const drawn = await ink(page);
  expect(Math.min(...drawn)).toBeGreaterThan(0);

  // It moves.
  const first = await now(page);
  expect(first).toBeGreaterThan(1_000_000);
  await expect.poll(() => now(page)).toBeGreaterThan(first);

  await expect(breakIt(page)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Break it', exact: true })).toHaveCount(0);
  await expect(pause(page)).toBeVisible();
  await expect(pause(page)).not.toHaveAttribute('aria-pressed');
  // Nothing was asked for yet: no link into the Lab, and nothing announced.
  await expect(toLab(page)).toHaveCount(0);
  await expect(page.locator('#trace-caption')).not.toHaveAttribute('aria-live');
  expect(workers).toHaveLength(1);
  expect(problems).toEqual([]);
});

for (const width of [390, 1000, 1440]) {
  test(`nothing on the page moves when the live picture comes, at ${String(width)} pixels`, async ({
    page,
  }) => {
    // Tall enough to hold the whole page, so that every part of it counts.
    await page.setViewportSize({ width, height: 2_100 });
    await page.addInitScript(() => {
      const shifts: number[] = [];
      (window as unknown as { __shifts: number[] }).__shifts = shifts;
      const places = (): string =>
        ['.folder-head .button:not([hidden])', '#trace-stage', '#trace-caption', 'footer']
          .map((selector) => {
            const box = document.querySelector(selector)?.getBoundingClientRect();
            return [box?.x, (box?.y ?? 0) + scrollY, box?.width, box?.height].join(' ');
          })
          .join('\n');
      // The page's own fonts may move its words as they come, and its folders settle as it opens.
      // What counts is after both, while the still picture draws itself in, up to and past the
      // moment the live one takes its place.
      addEventListener('load', () => {
        void document.fonts.ready.then(async () => {
          await Promise.allSettled(
            document
              .getAnimations()
              .filter(({ effect }) => {
                const moved = effect instanceof KeyframeEffect ? effect.target : null;
                return !(moved instanceof SVGElement);
              })
              .map((animation) => animation.finished),
          );
          const from = performance.now();
          Object.assign(window, {
            __places: places,
            __before: places(),
            __live: document.querySelector('.trace.is-live') !== null,
          });
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (entry.startTime > from) {
                shifts.push((entry as unknown as { value: number }).value);
              }
            }
          }).observe({ type: 'layout-shift' });
        });
      });
    });
    await liveHome(page);
    await page.waitForTimeout(500);
    const seen = await page.evaluate(() => {
      const kept = window as unknown as {
        __shifts: number[];
        __before: string;
        __live: boolean;
        __places: () => string;
      };
      return {
        shifts: kept.__shifts,
        wasLive: kept.__live,
        before: kept.__before,
        after: kept.__places(),
      };
    });
    expect(seen.wasLive).toBe(false);
    // The run's id is as wide as its letters, so another id starts a few pixels from where the
    // last one did, at the right end of its row. That is all.
    expect(seen.shifts.reduce((sum, shift) => sum + shift, 0)).toBeLessThan(0.000_01);
    expect(seen.after).toBe(seen.before);
    // The canvas is exactly over the picture it replaces.
    const boxes = await page.evaluate(() => {
      const box = (selector: string) => {
        const found = [...document.querySelectorAll(selector)].find(
          (element) => getComputedStyle(element).display !== 'none',
        );
        const { x, y, width: across, height } = found?.getBoundingClientRect() ?? new DOMRect();
        return [x, y, across, height].map((value) => Math.round(value * 10) / 10);
      };
      return { still: box('svg.trace-picture'), live: box('canvas.trace-live') };
    });
    expect(boxes.live).toEqual(boxes.still);
  });
}

test('Pause holds the run where it is, and Play goes on from there', async ({ page }) => {
  await liveHome(page);
  await pause(page).click();
  await expect(play(page)).toBeVisible();
  await expect.poll(() => plays(page)).toBe(false);
  const held = await now(page);
  const drawn = await ink(page);
  await page.waitForTimeout(600);
  expect(await now(page)).toBe(held);
  expect(await ink(page)).toEqual(drawn);
  await play(page).click();
  await expect(pause(page)).toBeVisible();
  await expect.poll(() => now(page)).toBeGreaterThan(held);
  expect(await now(page)).toBeLessThan(held + 1_000_000);
});

test('"Break it" by keyboard cuts off the leader, names the next, and the Lab opens that run', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const problems = problemsOf(page);
  await liveHome(page);
  await expect(page.locator('#trace-caption')).toHaveText(LEADS);
  const old = (await said(page)).slice(0, 2);
  for (let presses = 0; presses < 10; presses += 1) {
    await page.keyboard.press('Tab');
    if (await breakIt(page).evaluate((element) => element === document.activeElement)) break;
  }
  await expect(breakIt(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#trace-caption')).toHaveText(CUT);
  expect((await said(page)).slice(0, 2)).toBe(old);
  await expect(page.locator('#trace-caption')).toHaveAttribute('aria-live', 'polite');
  const cutAt = await now(page);
  await expect(page.locator('#trace-caption')).toHaveText(WON, { timeout: AN_ELECTION });
  expect(await now(page)).toBeLessThan(cutAt + 3_000_000);
  expect(WON.exec(await said(page))?.[2]).not.toBe(old);

  // The link follows the run while it plays, and stands still with it.
  const first = (await toLab(page).getAttribute('href')) ?? '';
  await expect.poll(() => toLab(page).getAttribute('href')).not.toBe(first);
  await pause(page).click();
  await expect.poll(() => plays(page)).toBe(false);
  const address = (await toLab(page).getAttribute('href')) ?? '';
  expect(address).toMatch(/^\/lab#r=[\w-]+$/);
  const decoded = decodeRunLink(address.slice('/lab#r='.length));
  expect(decoded.ok && decoded.link.events).toBe(
    await page.evaluate(() => (window as unknown as Watched).__state?.events),
  );
  expect(decoded.ok && decoded.link.description.interventions).toHaveLength(1);

  const id = (await page.locator('#run-id').textContent()) ?? '';
  await toLab(page).click();
  await expect(page.locator('#lab-seed')).toHaveText(id, { timeout: 10_000 });
  await expect(page.locator('#lab-faults-list li')).toHaveCount(1);
  await expect(page.locator('#lab-faults-list li')).toContainText(`isolate ${old}`);
  expect(problems).toEqual([]);
});

test('three presses leave no majority: the page says so, and there is no leader left to cut off', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await liveHome(page);
  await breakIt(page).click();
  await expect(page.locator('#trace-caption')).toHaveText(CUT);
  // Pressed while nobody leads: it waits for the next leader, says so, and cuts it off.
  await breakIt(page).click();
  await expect(page.locator('#trace-caption')).toHaveText(/ Waiting for a leader to cut off\.$/);
  const first = (await said(page)).slice(0, 2);
  await expect(page.locator('#trace-caption')).not.toHaveText(new RegExp(`^${first} `), {
    timeout: AN_ELECTION,
  });
  await expect(page.locator('#trace-caption')).toHaveText(WON, { timeout: AN_ELECTION });
  await breakIt(page).click();
  await expect(page.locator('#trace-caption')).toHaveText(
    new RegExp(`${CUT.source} ${NO_MAJORITY}$`),
  );

  await expect(breakIt(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(breakIt(page)).toHaveAccessibleDescription(new RegExp(NO_MAJORITY));
  // The button keeps the focus, and a press does nothing more.
  await breakIt(page).focus();
  await page.keyboard.press('Enter');
  await expect(breakIt(page)).toBeFocused();
  const asked = await page.evaluate(() => (window as unknown as Watched).__asked);
  expect(asked.filter((kind) => kind === 'cut-off-the-leader')).toHaveLength(3);
  const link = (await toLab(page).getAttribute('href'))?.slice('/lab#r='.length) ?? '';
  const decoded = decodeRunLink(link);
  expect(decoded.ok && decoded.link.description.interventions).toHaveLength(3);
});

test('the run rests while the folder is out of view, and goes on when it comes back', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 400 });
  await page.addInitScript(WATCH_WORKER);
  await page.goto('/');
  // The folder is under this small screen's foot: the live picture is there, and nothing plays.
  await expect(page.locator('#trace')).toHaveClass(/\bis-live\b/, { timeout: 5_000 });
  const start = await now(page);
  await page.waitForTimeout(500);
  expect(await plays(page)).toBe(false);
  expect(await now(page)).toBe(start);

  const scroll = (to: number) =>
    page.evaluate((top) => {
      scrollTo({ top, behavior: 'instant' });
    }, to);
  await scroll(500);
  await expect.poll(() => now(page)).toBeGreaterThan(start);
  await scroll(0);
  await expect.poll(() => plays(page)).toBe(false);
  const rested = await now(page);
  await page.waitForTimeout(500);
  expect(await now(page)).toBe(rested);
  await scroll(500);
  await expect.poll(() => now(page)).toBeGreaterThan(rested);

  // Paused by the visitor, it stays so when the folder comes back.
  await pause(page).click();
  await scroll(0);
  await page.waitForTimeout(200);
  await scroll(500);
  await page.waitForTimeout(500);
  expect(await plays(page)).toBe(false);
  await expect(play(page)).toBeVisible();
});

test('the run rests while the tab is hidden', async ({ page }) => {
  await liveHome(page);
  await expect.poll(() => plays(page)).toBe(true);
  const hide = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await hide(true);
  await expect.poll(() => plays(page)).toBe(false);
  await hide(false);
  await expect.poll(() => plays(page)).toBe(true);
});

test('the run stops by itself at 30 s with no cut and 10 s after one, says so, and Play goes on', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as Watched).__speed = 'full';
  });
  await liveHome(page);
  await expect(page.locator('#trace-caption')).toHaveText(/^n[1-5] leads term \d+\. Paused\.$/, {
    timeout: 15_000,
  });
  // As fast as it goes, a slice of the run is a few seconds long: it stops in the first past it.
  const stopped = await now(page);
  expect(stopped).toBeGreaterThanOrEqual(30_000_000);
  expect(stopped).toBeLessThan(40_000_000);
  await expect(play(page)).toBeVisible();

  await breakIt(page).click();
  await expect(page.locator('#trace-caption')).toHaveText(/ won term .*\. Paused\.$/, {
    timeout: 15_000,
  });
  const after = await now(page);
  expect(after).toBeGreaterThanOrEqual(stopped + 10_000_000);
  expect(after).toBeLessThan(stopped + 20_000_000);

  await play(page).click();
  await expect.poll(() => now(page)).toBeGreaterThan(after);
});

test.describe('with reduced motion asked for', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });

  test('the still picture stays until "Break it" is pressed, which plays a run and cuts off its leader', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const problems = problemsOf(page);
    await page.addInitScript(WATCH_WORKER);
    await page.goto('/');
    await expect(breakIt(page)).toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole('link', { name: 'Break it', exact: true })).toHaveCount(0);
    await page.waitForTimeout(1_000);
    await expectStill(page);
    expect(await plays(page)).toBe(false);

    await breakIt(page).click();
    await expect(canvas(page)).toBeVisible();
    await expect(page.locator('#run-id')).not.toHaveText(STILL_ID);
    await expect(page.locator('#trace-caption')).toHaveText(CUT);
    await expect(page.locator('#trace-caption')).toHaveText(WON, { timeout: AN_ELECTION });
    await expect(toLab(page)).toBeVisible();
    await pause(page).click();
    await expect.poll(() => plays(page)).toBe(false);
    expect(problems).toEqual([]);
  });

  test('after a restart of the worker nothing moves until it is pressed again', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.addInitScript(WATCH_WORKER);
    await page.goto('/');
    await breakIt(page).click({ timeout: 5_000 });
    await expect(canvas(page)).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as Watched).__silence = true;
    });
    await expect(canvas(page)).toHaveCount(0, { timeout: 10_000 });
    await expectStill(page);
    await breakIt(page).click();
    await expect(canvas(page)).toBeVisible();
    await expect(page.locator('#trace-caption')).toHaveText(CUT);
  });
});

test('with scripts turned off the page is the still page, and "Break it" leads to the Lab', async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/');
  await expectStill(page);
  await expect(page.getByRole('link', { name: 'Break it', exact: true })).toHaveAttribute(
    'href',
    '/lab',
  );
  await expect(page.locator('button:visible')).toHaveCount(0);
  await context.close();
});

test('a worker that stops answering is replaced: the page says so and shows a fresh run that works', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const problems = problemsOf(page);
  await liveHome(page);
  await breakIt(page).click();
  await expect(toLab(page)).toBeVisible();
  const first = (await page.locator('#run-id').textContent()) ?? '';
  await page.evaluate(() => {
    (window as unknown as Watched).__silence = true;
  });
  const caption = page.locator('#trace-caption');
  await expect(caption).toHaveText(
    /^The simulation stopped answering and was restarted\. n[1-5] leads term \d+\.$/,
    { timeout: 10_000 },
  );
  const id = page.locator('#run-id');
  await expect(id).toHaveText(ID);
  await expect(id).not.toHaveText(first);
  await expect(canvas(page)).toHaveAccessibleName(
    `The trace of run ${(await id.textContent()) ?? ''} as it runs`,
  );
  // Nothing of the old run is left: nobody is cut off in this one, and there is no link to it.
  await expect(toLab(page)).toHaveCount(0);
  const start = await now(page);
  await expect.poll(() => now(page)).toBeGreaterThan(start);
  await breakIt(page).click();
  await expect(caption).toHaveText(CUT);
  await expect(toLab(page)).toBeVisible();
  expect(problems).toEqual([]);
});

test('when no worker will start again, the page is the still page, and "Break it" the link', async ({
  page,
}) => {
  const problems = problemsOf(page);
  await liveHome(page);
  await breakIt(page).click();
  await expect(breakIt(page)).toBeFocused();
  await page.evaluate(() => {
    (window as unknown as Watched).__refuse = true;
    (window as unknown as Watched).__silence = true;
  });
  await expect(canvas(page)).toHaveCount(0, { timeout: 15_000 });
  await expectStill(page);
  const link = page.getByRole('link', { name: 'Break it', exact: true });
  await expect(link).toHaveAttribute('href', '/lab');
  // The keyboard's focus stays on "Break it", whichever it is.
  await expect(link).toBeFocused();
  await expect(page.locator('button:visible')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('a worker whose file will not load leaves the page as it was built', async ({ page }) => {
  await page.route(/\/_astro\/worker-[\w-]+\.js$/, (route) => route.abort());
  await page.goto('/');
  await page.waitForTimeout(3_000);
  await expectStill(page);
  await expect(page.getByRole('link', { name: 'Break it', exact: true })).toBeVisible();
  await expect(breakIt(page)).toHaveCount(0);
});

for (const width of [320, 390, 1440]) {
  test(`after a cut the page fits ${String(width)} pixels, and its controls are targets of 44`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await liveHome(page);
    if (width < 640) await expect(canvas(page)).toHaveClass(/\btrace-picture--tall\b/);
    const stage = await page.locator('#trace-stage').boundingBox();
    await breakIt(page).click();
    await expect(toLab(page)).toBeVisible();
    for (const control of [breakIt(page), pause(page), toLab(page)]) {
      const box = await control.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    }
    // The link came without moving the picture under the visitor's hand.
    expect(await page.locator('#trace-stage').boundingBox()).toEqual(stage);
    const scroll = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      view: document.documentElement.clientWidth,
    }));
    expect(scroll.page).toBeLessThanOrEqual(scroll.view);
  });
}

test.describe('accessibility', () => {
  // The checker injects its own script, which the site's policy rightly refuses.
  test.use({ bypassCSP: true });

  test('the live page has no detectable accessibility problem, before a cut and after three', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await liveHome(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    for (let cuts = 1; cuts <= 3; cuts += 1) {
      const before = await said(page);
      await breakIt(page).click();
      await expect(page.locator('#trace-caption')).not.toHaveText(before);
      if (cuts < 3) {
        await expect(page.locator('#trace-caption')).toHaveText(WON, { timeout: AN_ELECTION });
      }
    }
    await expect(page.locator('#trace-caption')).toContainText(NO_MAJORITY, {
      timeout: AN_ELECTION,
    });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
});
