import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { decodeRunLink } from '../../src/engine/record/link.ts';
import type { RunDescription } from '../../src/engine/run.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';

// The home page's live first screen, under the real content policy: the still picture gives way to
// a run that plays, "Break it" cuts off its leader, and whatever goes wrong leaves the page as it
// was built.

const STILL_ID = '9C41-07E2';
const ID = /^[0-9A-F]{4}-[0-9A-F]{4}$/;
const LEADS = /^n[1-5] leads term \d+\.$/;
const CUT = /^n[1-5] was cut off at \d+\.\d\d\u00a0s\./;
/** What the rules and the checker say once they have looked at what a cut led to. */
const HELD = 'No acknowledged write lost, and one order explains every answer.';
const WON = new RegExp(
  String.raw`^(n[1-5]) was cut off at \d+\.\d\d\u00a0s\. \d+\.\d\d\u00a0s later (n[1-5]) won term \d+(; \d operations? waited for a leader in between)?\. ${HELD}$`,
);
const NO_MAJORITY =
  'Three of the five servers are cut off now: the two left cannot elect a leader, so no more operations can be carried out.';
// Elections take 0.15 to 0.3 s of the run as a rule and two or three tries at times: 20 times
// that at 1/20 speed.
const AN_ELECTION = 40_000;
/** How long the live picture has to come, where a test is not about that: a page load may stall. */
const LIVE_WITHIN = 15_000;
/** What the caption says of the three cuts once the run has stopped by itself: no more is left to come. */
const OVER = `Three of the five servers are cut off now: the two left cannot elect a leader. ${HELD} Play starts a new run.`;
/** How long a run at real speed takes to stop by itself, ten seconds after the last cut, with room. */
const STOPPED_WITHIN = 30_000;
/** How long the page has to notice a worker that is silent, 8 s of ticks on time, and say so. */
const RESTARTED_WITHIN = 25_000;

/** The first of the runs' seeds: soon after a cut of its leader, each of them elects another. */
const SEED = 37;

/**
 * Wraps `Worker` in the page, so that a test can read what passes between the page and its worker:
 * the run's time and whether it plays, and what the page asked for. With `__speed` every run plays
 * at that speed. It keeps where each `pause` was asked for: the run's time in the state that made
 * the page ask, and in the one before. With `__silence` the first worker is not heard any more;
 * with `__refuse` no later one starts, as one whose file will not load. It counts the workers made,
 * and those ended.
 *
 * The page draws a seed for each run. Here the runs have the same seeds every time, one after
 * another from SEED on: a rare run, slow to elect a leader, would fail a test for no fault of the
 * page. `__drawn` leaves the page its own, and with `__description` it is this run that starts.
 * What the page has a screen reader say is kept in `__told`.
 */
const WATCH_WORKER = `
(() => {
  const Real = window.Worker;
  let made = 0;
  window.__asked = [];
  window.__state = null;
  window.__pauses = [];
  window.__made = 0;
  window.__ended = 0;
  window.__told = [];
  let runs = 0;
  const begun = (message) => {
    const description = window.__description ??
      (window.__drawn ? message.description : { ...message.description, seed: { high: 0, low: ${String(SEED)} + runs } });
    runs += 1;
    return { ...message, description };
  };
  addEventListener('DOMContentLoaded', () => {
    const told = document.querySelector('#trace-told');
    // The Lab, where a test follows a link to it, has none.
    if (told === null) return;
    new MutationObserver(() => {
      if (told.textContent !== '') window.__told.push(told.textContent);
    }).observe(told, { childList: true, characterData: true, subtree: true });
  });
  window.Worker = function (url, options) {
    made += 1;
    window.__made = made;
    if (made > 1 && window.__refuse) {
      const fake = new EventTarget();
      fake.postMessage = () => {};
      fake.terminate = () => {};
      setTimeout(() => fake.dispatchEvent(new Event('error')), 0);
      return fake;
    }
    const first = made === 1;
    const worker = new Real(url, options);
    const terminate = worker.terminate.bind(worker);
    worker.terminate = () => {
      window.__ended += 1;
      terminate();
    };
    const post = worker.postMessage.bind(worker);
    worker.postMessage = (message) => {
      if (message.kind !== 'ping') window.__asked.push(message.kind);
      if (message.kind === 'start') post(begun(message));
      else post(message.kind === 'play' && window.__speed ? { ...message, speed: window.__speed } : message);
    };
    const add = worker.addEventListener.bind(worker);
    worker.addEventListener = (type, listener) =>
      add(type, type !== 'message' ? listener : (event) => {
        if (first && window.__silence) return;
        const before = window.__state;
        const asked = window.__asked.length;
        if (event.data.kind === 'state') window.__state = event.data;
        listener(event);
        if (window.__asked.slice(asked).includes('pause')) {
          window.__pauses.push({ before: before?.now ?? -1, now: window.__state.now });
        }
      });
    return worker;
  };
})();
`;

interface Watched {
  __asked: string[];
  __state: { now: number; playing: boolean; events: number } | null;
  __pauses: { before: number; now: number }[];
  __made: number;
  __ended: number;
  __told: string[];
  __drawn?: boolean;
  __description?: RunDescription;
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
/** The first screen's own: the itinerary further down has a link of the same words to its run. */
const toLab = (page: Page) =>
  page.locator('.folder-head').getByRole('link', { name: 'Open this run in the Lab' });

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

async function liveHome(page: Page, within = LIVE_WITHIN): Promise<void> {
  await page.addInitScript(WATCH_WORKER);
  await page.goto('/');
  await expect(canvas(page)).toBeVisible({ timeout: within });
}

/** Every run of the page plays at this speed, instead of 1/20. */
async function playAt(page: Page, speed: string): Promise<void> {
  await page.addInitScript((value) => {
    (window as unknown as Watched).__speed = value;
  }, speed);
}

/** What the page had a screen reader say so far. */
const told = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as Watched).__told);

/** The two messages of a press: that the leader is cut off, and what the caption says of it. */
function messagesOf(caption: string): string[] {
  const [, node = '', came = ''] =
    /^(n[1-5]) was cut off at \d+\.\d\d\u00a0s\. (.+)$/.exec(caption) ?? [];
  return [`${node} is cut off.`, came];
}

const silence = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as unknown as Watched).__silence = true;
  });

/** When the cut the caption tells of came, in seconds as it says it; "" before the first. */
const cutSaid = async (page: Page): Promise<string> =>
  /^n[1-5] was cut off at (\d+\.\d\d)\u00a0s\./.exec(await said(page))?.[1] ?? '';

/**
 * Presses "Break it" until three servers are cut off, each press once the election after the last
 * cut is won. The caption of the last cut changes by itself too (it counts the operations that
 * waited), so each time the caption of a later cut is waited for, and then what came of that cut.
 * Under a test that plays at full speed the run could end before the third press; at real speed
 * there is time.
 */
async function cutThree(page: Page): Promise<void> {
  let last = -1;
  for (let cuts = 1; cuts <= 3; cuts += 1) {
    await breakIt(page).click();
    await expect
      .poll(async () => Number((await cutSaid(page)) || -1), { timeout: AN_ELECTION })
      .toBeGreaterThan(last);
    const cut = await cutSaid(page);
    last = Number(cut);
    await expect(page.locator('#trace-caption')).toHaveText(
      new RegExp(`cut off at ${cut}\u00a0s\\..*${cuts < 3 ? ' won term ' : NO_MAJORITY}`),
      { timeout: AN_ELECTION },
    );
  }
}

/** The page's foot, from the page's top. */
const foot = (page: Page): Promise<number> =>
  page.locator('footer').evaluate((element) => element.getBoundingClientRect().top + scrollY);

/** The page as it was built: the still picture, its words and the link. */
async function expectStill(page: Page): Promise<void> {
  await expect(page.locator('#run-id')).toHaveText(STILL_ID);
  await expect(page.locator('#trace svg.trace-picture:visible')).toHaveCount(1);
  await expect(page.locator('#trace-caption')).toHaveText(/ later n[1-5] won term 2; /);
  await expect(page.locator('#trace-caption')).toHaveText(
    / No acknowledged write lost in this run, and one order explains every answer\.\s*$/,
  );
  await expect(page.locator('#trace-told')).toBeEmpty();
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
  await liveHome(page, 5_000);

  const id = page.locator('#run-id');
  await expect(id).toHaveText(ID);
  await expect(id).not.toHaveText(STILL_ID);
  await expect(page.locator('#trace svg.trace-picture:visible')).toHaveCount(0);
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
  expect(await told(page)).toEqual([]);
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
              .filter(({ effect, timeline }) => {
                // What is further down moves with the scrolling, and so never ends by itself.
                if (timeline !== document.timeline) return false;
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
  const caption = page.locator('#trace-caption');
  await expect(caption).toHaveText(LEADS);
  await pause(page).click();
  await expect(play(page)).toBeVisible();
  await expect.poll(() => plays(page)).toBe(false);
  // The run rests: the checks say how it stands at this moment, cut or no cut.
  await expect(caption).toHaveText(new RegExp(`^n[1-5] leads term \\d+\\. ${HELD}$`));
  const held = await now(page);
  const drawn = await ink(page);
  await page.waitForTimeout(600);
  expect(await now(page)).toBe(held);
  expect(await ink(page)).toEqual(drawn);
  await play(page).click();
  await expect(pause(page)).toBeVisible();
  await expect(caption).toHaveText(LEADS);
  await expect.poll(() => now(page)).toBeGreaterThan(held);
  expect(await now(page)).toBeLessThan(held + 1_000_000);
});

test('a run of a seed the page drew itself plays, is broken and is checked', async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    (window as unknown as Watched).__drawn = true;
  });
  await playAt(page, 'fifth');
  await liveHome(page);
  await expect(page.locator('#run-id')).not.toHaveText(/^0000-00/);
  await breakIt(page).click();
  await expect(page.locator('#trace-caption')).toHaveText(WON, { timeout: AN_ELECTION });
});

/** What of the first screen is in the window: the button and the answer whole, and how much trace. */
const inWindow = (page: Page): Promise<{ button: boolean; answer: boolean; trace: number }> =>
  page.evaluate(() => {
    const box = (id: string) => {
      const element = document.getElementById(id);
      if (element === null) throw new Error(`no #${id}`);
      return element.getBoundingClientRect();
    };
    const whole = ({ top, bottom }: DOMRect) => top >= 0 && bottom <= innerHeight;
    const trace = box('trace-stage');
    return {
      button: whole(box('break-it')),
      answer: whole(box('trace-caption')),
      trace: Math.round(Math.min(trace.bottom, innerHeight) - Math.max(trace.top, 0)),
    };
  });

/** Where the picture stands under the button, however far the page is scrolled. */
const underButton = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const top = (id: string) => document.getElementById(id)?.getBoundingClientRect().top ?? NaN;
    return Math.round(top('trace-stage') - top('break-it'));
  });

// Whole screens, and what a browser's own bars leave of them.
for (const [width, height] of [
  [1440, 900],
  [1366, 768],
  [1536, 730],
  [1366, 641],
  [768, 1024],
  [390, 844],
  [390, 664],
  [390, 600],
] as const) {
  test(`"Break it" is answered under the button, over the trace, in a window of ${String(width)} by ${String(height)}`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height });
    await liveHome(page);
    const stands = await underButton(page);
    await breakIt(page).click();
    await expect(page.locator('#trace-caption')).toHaveText(CUT);
    const together = async () => {
      const { button, answer, trace } = await inWindow(page);
      return button && answer && trace >= 240;
    };
    await expect.poll(together).toBe(true);
    await expect(page.locator('#trace-caption')).toHaveText(WON, { timeout: AN_ELECTION });
    expect(await together()).toBe(true);
    // The answer came into the room that was kept for it: the picture has not moved under the button.
    expect(await underButton(page)).toBe(stands);
    const [button, caption, stage] = await Promise.all([
      breakIt(page).boundingBox(),
      page.locator('#trace-caption').boundingBox(),
      page.locator('#trace-stage').boundingBox(),
    ]);
    expect(caption?.y).toBeGreaterThan((button?.y ?? 0) + (button?.height ?? 0));
    expect((caption?.y ?? 0) + (caption?.height ?? 0)).toBeLessThan(stage?.y ?? 0);
  });
}

test('in a window with room for the button, the answer and the trace a press moves nothing', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  await liveHome(page);
  expect((await inWindow(page)).trace).toBeGreaterThanOrEqual(240);
  await breakIt(page).click();
  await expect(page.locator('#trace-caption')).toHaveText(WON, { timeout: AN_ELECTION });
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test('a press is told to a screen reader at once, then what came of it, and nothing twice', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await playAt(page, 'fifth');
  await liveHome(page);
  const caption = page.locator('#trace-caption');
  await breakIt(page).click();
  await expect(caption).toHaveText(WON, { timeout: AN_ELECTION });
  const first = await said(page);
  // Two more verdicts at least.
  await page.waitForTimeout(700);
  expect(await told(page)).toEqual(messagesOf(first));
  await breakIt(page).click();
  await expect(caption).not.toContainText(first);
  await expect(caption).toHaveText(WON, { timeout: AN_ELECTION });
  await page.waitForTimeout(700);
  expect(await told(page)).toEqual([...messagesOf(first), ...messagesOf(await said(page))]);
});

test('a check that fails is said, with the run it failed in', async ({ page }) => {
  test.setTimeout(60_000);
  // The run known to fail with a planted bug, which the page itself never switches on.
  const { description } = KNOWN_RUNS['trust-the-clock'];
  await page.addInitScript((value) => {
    (window as unknown as Watched).__description = value;
  }, description);
  await playAt(page, 'fifth');
  await liveHome(page);
  const caption = page.locator('#trace-caption');
  await expect(caption).toHaveText(
    / won term 2; .* A check failed in this run: open it in the Lab\. Paused\.$/,
    { timeout: 30_000 },
  );
  expect(await said(page)).not.toContain(HELD);
  const door = caption.getByRole('link', { name: 'open it in the Lab', exact: true });
  const read = decodeRunLink(((await door.getAttribute('href')) ?? '').slice('/lab#r='.length));
  expect(read.ok && read.link.description).toEqual(description);
  await door.click();
  await expect(page.locator('#lab-verdict')).toHaveText('Answers not linearizable', {
    timeout: 15_000,
  });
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
  // The press is heard at once. Nothing is said of the checks before what came of it is known.
  expect(await said(page)).not.toContain(HELD);
  expect(await told(page)).toEqual([`${old} is cut off.`]);
  const cutAt = await now(page);
  await expect(page.locator('#trace-caption')).toHaveText(WON, { timeout: AN_ELECTION });
  expect(await now(page)).toBeLessThan(cutAt + 3_000_000);
  expect(WON.exec(await said(page))?.[2]).not.toBe(old);
  expect(await told(page)).toEqual(messagesOf(await said(page)));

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
  await expect(page.locator('#lab-faults-list li')).toContainText(`cut off ${old}`);
  expect(problems).toEqual([]);
});

/**
 * Keeps, in page pixels, how far the name of a fault reached at the most on the live picture, and
 * how often one was drawn. A canvas holds no words to ask for: they are read as they are written.
 */
const WATCH_NAMES = `
(() => {
  const write = CanvasRenderingContext2D.prototype.fillText;
  window.__names = { drawn: 0, left: Infinity, right: -Infinity };
  CanvasRenderingContext2D.prototype.fillText = function (text, x, y) {
    write.call(this, text, x, y);
    if (!text.startsWith('cut off')) return;
    const { a, e } = this.getTransform();
    const wide = this.measureText(text).width;
    const from = this.textAlign === 'right' ? x - wide : x;
    const box = this.canvas.getBoundingClientRect();
    const scale = box.width / this.canvas.width;
    const names = window.__names;
    names.drawn += 1;
    names.left = Math.min(names.left, box.left + (a * from + e) * scale);
    names.right = Math.max(names.right, box.left + (a * (from + wide) + e) * scale);
  };
})();
`;

for (const width of [700, 900, 1200]) {
  test(`the name of a cut just made is in sight at ${String(width)} pixels, where the folder cuts the picture`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(WATCH_NAMES);
    await liveHome(page);
    await breakIt(page).click();
    await expect(page.locator('#trace-caption')).toHaveText(CUT);
    interface Names {
      __names: { drawn: number; left: number; right: number };
    }
    const names = () => page.evaluate(() => (window as unknown as Names).__names);
    // From the first frame that shows it until it has moved well away from the edge.
    const cutAt = await now(page);
    await expect.poll(() => now(page), { timeout: 15_000 }).toBeGreaterThan(cutAt + 150_000);
    const { drawn, left, right } = await names();
    const figure = await page.locator('#trace').boundingBox();
    if (figure === null) throw new Error('no picture');
    // The case is there: the picture is wider than what is seen of it.
    expect((await canvas(page).boundingBox())?.width ?? 0).toBeGreaterThan(figure.width);
    expect(drawn).toBeGreaterThan(5);
    expect(left).toBeGreaterThanOrEqual(figure.x);
    expect(right).toBeLessThanOrEqual(figure.x + figure.width);
  });
}

/** Keeps how far each word of the live picture reached at the most, in page pixels. */
const WATCH_WORDS = `
(() => {
  const write = CanvasRenderingContext2D.prototype.fillText;
  window.__words = {};
  CanvasRenderingContext2D.prototype.fillText = function (text, x, y) {
    write.call(this, text, x, y);
    const { a, e } = this.getTransform();
    const wide = this.measureText(text).width;
    const end = this.textAlign === 'right' ? x : this.textAlign === 'center' ? x + wide / 2 : x + wide;
    const box = this.canvas.getBoundingClientRect();
    const right = box.left + ((a * end + e) * box.width) / this.canvas.width;
    window.__words[text] = Math.max(window.__words[text] ?? 0, right);
  };
})();
`;

for (const width of [1280, 1320, 1366, 1400]) {
  test(`no word of the first picture is cut at ${String(width)} pixels, still or live`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(WATCH_WORDS);
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    const still = await page.locator('#trace').evaluate((figure) => {
      const edge = figure.getBoundingClientRect().right;
      const words = [...figure.querySelectorAll('.trace-picture--wide text')].filter(
        (word) => getComputedStyle(word).display !== 'none',
      );
      const past = words.filter((word) => word.getBoundingClientRect().right > edge);
      return { edge, count: words.length, past: past.map((word) => word.textContent) };
    });
    expect(still.count).toBeGreaterThan(10);
    expect(still.past).toEqual([]);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await liveHome(page);
    await page.waitForTimeout(500);
    const live = await page.evaluate(
      () => (window as unknown as { __words: Record<string, number> }).__words,
    );
    expect(Object.keys(live).length).toBeGreaterThan(10);
    expect(Object.entries(live).filter(([, right]) => right > still.edge)).toEqual([]);
    // Where there is room for it the leader has its name; at 1320 it is a matter of a pixel.
    const named = Object.keys(live).some((word) => word.startsWith('leader, term'));
    if (width !== 1320) expect(named).toBe(width > 1320);
  });
}

// As wide as the words of a sheet of A4 and of Letter.
for (const width of [718, 740]) {
  for (const which of ['still', 'live'] as const) {
    test(`on paper the ${which} picture is whole, at ${String(width)} pixels`, async ({ page }) => {
      if (which === 'still') {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.goto('/');
      } else {
        await liveHome(page);
      }
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ media: 'print', reducedMotion: 'no-preference' });
      const seen = await page.locator('#trace').evaluate((figure, live) => {
        const picture = figure.querySelector(live ? 'canvas' : 'svg.trace-picture--wide');
        const [paper, drawn] = [figure, picture ?? figure].map((each) =>
          each.getBoundingClientRect(),
        );
        return {
          left: (drawn?.left ?? 0) - (paper?.left ?? 0),
          right: (paper?.right ?? 0) - (drawn?.right ?? 0),
          bottom: (paper?.bottom ?? 0) - (drawn?.bottom ?? 0),
          shape: (drawn?.width ?? 0) / (drawn?.height ?? 1),
          // Printed while it is still being drawn in, it is not cut by that either.
          moves: picture?.getAnimations().length,
        };
      }, which === 'live');
      expect(seen.left).toBeGreaterThanOrEqual(0);
      expect(seen.right).toBeGreaterThanOrEqual(0);
      expect(seen.bottom).toBeGreaterThanOrEqual(0);
      expect(seen.moves).toBe(0);
      const shape = await page
        .locator('#trace svg.trace-picture--wide')
        .evaluate((svg: SVGSVGElement) => svg.viewBox.baseVal.width / svg.viewBox.baseVal.height);
      expect(seen.shape).toBeCloseTo(shape, 1);
    });
  }
}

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
  expect(await told(page)).toEqual([`${first} is cut off.`, 'Waiting for a leader to cut off.']);
  await expect(page.locator('#trace-caption')).not.toHaveText(new RegExp(`^${first} `), {
    timeout: AN_ELECTION,
  });
  await expect(page.locator('#trace-caption')).toHaveText(WON, { timeout: AN_ELECTION });
  const second = await said(page);
  await breakIt(page).click();
  await expect(page.locator('#trace-caption')).toHaveText(
    new RegExp(`${CUT.source} ${NO_MAJORITY} ${HELD}$`),
  );
  const third = (await said(page)).slice(0, 2);
  expect(await told(page)).toEqual([
    `${first} is cut off.`,
    'Waiting for a leader to cut off.',
    ...messagesOf(second),
    `${third} is cut off.`,
    `${NO_MAJORITY} ${HELD}`,
  ]);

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
  await expect(page.locator('#trace')).toHaveClass(/\bis-live\b/, { timeout: LIVE_WITHIN });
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
  await playAt(page, 'full');
  await liveHome(page);
  const pauses = () => page.evaluate(() => (window as unknown as Watched).__pauses);
  await expect(page.locator('#trace-caption')).toHaveText(
    new RegExp(`^n[1-5] leads term \\d+\\. ${HELD} Paused\\.$`),
    { timeout: 15_000 },
  );
  await expect(play(page)).toBeVisible();
  // A slice of the run is long at this speed, how long is the machine's affair: the page asks for
  // the pause at the first state it hears past the stop, and not before.
  const [first] = await pauses();
  expect(first?.before).toBeLessThan(30_000_000);
  expect(first?.now).toBeGreaterThanOrEqual(30_000_000);

  await breakIt(page).click();
  await expect(page.locator('#trace-caption')).toHaveText(
    new RegExp(` won term .*\\. ${HELD} Paused\\.$`),
    { timeout: 15_000 },
  );
  const decoded = decodeRunLink(
    ((await toLab(page).getAttribute('href')) ?? '').slice('/lab#r='.length),
  );
  const [cut] = decoded.ok ? decoded.link.description.interventions : [];
  const cutAt = cut?.at ?? Number.NaN;
  const asked = await pauses();
  expect(asked).toHaveLength(2);
  expect(asked[1]?.before).toBeLessThan(cutAt + 10_000_000);
  expect(asked[1]?.now).toBeGreaterThanOrEqual(cutAt + 10_000_000);

  await expect.poll(() => plays(page)).toBe(false);
  const after = await now(page);
  await play(page).click();
  await expect.poll(() => now(page)).toBeGreaterThan(after);
});

test('stopped with three servers cut off, Play starts a new run, and there is a leader to cut off again', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await playAt(page, 'real');
  await liveHome(page);
  await cutThree(page);
  const caption = page.locator('#trace-caption');
  await expect(caption).toHaveText(new RegExp(`${CUT.source} ${OVER}$`), {
    timeout: STOPPED_WITHIN,
  });
  // Of the stop only what is new is told.
  expect((await told(page)).at(-1)).toBe('Play starts a new run.');
  await expect(breakIt(page)).toHaveAttribute('aria-disabled', 'true');
  const old = (await page.locator('#run-id').textContent()) ?? '';

  await play(page).click();
  await expect(page.locator('#run-id')).not.toHaveText(old);
  await expect(caption).toHaveText(/^n[1-5] leads term \d+\./);
  await expect(toLab(page)).toHaveCount(0);
  await expect(breakIt(page)).not.toHaveAttribute('aria-disabled');
  await expect(breakIt(page)).not.toHaveAttribute('aria-describedby');
  await breakIt(page).click();
  await expect(caption).toHaveText(CUT);
  await expect(toLab(page)).toBeVisible();
});

test('the room over the picture holds what is said there, still or live, at every width', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  const over: string[] = [];
  const live = [`n5 was cut off at 10.03\u00a0s. ${NO_MAJORITY} `, HELD] as const;
  for (let width = 320; width <= 1600; width += 5) {
    await page.setViewportSize({ width, height: 900 });
    const [room, still, longest] = await page
      .locator('#trace-caption')
      .evaluate((caption, [happened, verdict]) => {
        const words = [...caption.childNodes];
        const height = () => caption.getBoundingClientRect().height;
        const asBuilt = height();
        const strong = document.createElement('strong');
        strong.textContent = verdict;
        caption.replaceChildren(happened, strong);
        const asLongest = height();
        caption.replaceChildren();
        const empty = height();
        caption.replaceChildren(...words);
        return [empty, asBuilt, asLongest] as const;
      }, live);
    if (still > room || longest > room) over.push(`${String(width)}: ${String([still, longest])}`);
  }
  expect(over).toEqual([]);
});

for (const width of [320, 340, 390, 470, 700, 820, 1440]) {
  test(`the page's foot stays where it is under the longest caption, at ${String(width)} pixels`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 900 });
    await playAt(page, 'real');
    await liveHome(page);
    await page.evaluate(() => document.fonts.ready);
    const before = await foot(page);
    await cutThree(page);
    await expect(page.locator('#trace-caption')).toContainText(OVER, { timeout: STOPPED_WITHIN });
    expect(await foot(page)).toBe(before);
  });
}

test('reduced motion switched on while the run plays pauses it, and Play still goes on', async ({
  page,
}) => {
  await liveHome(page);
  await expect.poll(() => plays(page)).toBe(true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(play(page)).toBeVisible();
  await expect.poll(() => plays(page)).toBe(false);
  await expect(canvas(page)).toBeVisible();
  const held = await now(page);
  await page.waitForTimeout(400);
  expect(await now(page)).toBe(held);
  await play(page).click();
  await expect.poll(() => now(page)).toBeGreaterThan(held);
});

test('with colours forced on a dark theme the live picture and the still one take them, and the button has an edge', async ({
  page,
}) => {
  await liveHome(page);
  await pause(page).click();
  await expect.poll(() => plays(page)).toBe(false);
  /** The colour most of the canvas's opaque pixels have. */
  const inkColour = () =>
    canvas(page).evaluate((element: HTMLCanvasElement) => {
      const copy = document.createElement('canvas');
      copy.width = element.width;
      copy.height = element.height;
      const context = copy.getContext('2d', { willReadFrequently: true });
      if (context === null) return 'nothing';
      context.drawImage(element, 0, 0);
      const { data } = context.getImageData(0, 0, copy.width, copy.height);
      const counts = new Map<string, number>();
      for (let place = 0; place < data.length; place += 4) {
        if (data[place + 3] !== 255) continue;
        const colour = `rgb(${[0, 1, 2].map((part) => String(data[place + part])).join(', ')})`;
        counts.set(colour, (counts.get(colour) ?? 0) + 1);
      }
      return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0] ?? 'nothing';
    });
  expect(await inkColour()).toBe('rgb(6, 43, 138)');
  await page.emulateMedia({ forcedColors: 'active', colorScheme: 'dark' });
  const ink = await page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.color = 'CanvasText';
    document.body.append(probe);
    const found = getComputedStyle(probe).color;
    probe.remove();
    return found;
  });
  expect(ink).not.toBe('rgb(6, 43, 138)');
  await expect.poll(inkColour).toBe(ink);
  await expect(page.locator('svg.trace-picture .lane').first()).toHaveCSS('stroke', ink);
  await expect(page.locator('svg.trace-picture text').first()).toHaveCSS('fill', ink);
  await expect(breakIt(page)).toHaveCSS('border-top-style', 'solid');
  await expect(breakIt(page)).toHaveCSS('border-top-width', '2px');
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
    await expect(breakIt(page)).toBeVisible({ timeout: LIVE_WITHIN });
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

  test('after three cuts and a restart of the worker nothing moves, and "Break it" works again', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    // A fifth of real time: three elections take a few seconds.
    await playAt(page, 'fifth');
    await page.addInitScript(WATCH_WORKER);
    await page.goto('/');
    await expect(breakIt(page)).toBeVisible({ timeout: LIVE_WITHIN });
    await cutThree(page);
    await expect(canvas(page)).toBeVisible();
    await expect(breakIt(page)).toHaveAttribute('aria-disabled', 'true');
    await silence(page);
    await expect(canvas(page)).toHaveCount(0, { timeout: RESTARTED_WITHIN });
    await expectStill(page);
    await expect(breakIt(page)).not.toHaveAttribute('aria-disabled');
    await expect(breakIt(page)).not.toHaveAttribute('aria-describedby');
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
    { timeout: RESTARTED_WITHIN },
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
  test.setTimeout(60_000);
  const problems = problemsOf(page);
  await liveHome(page);
  await breakIt(page).click();
  await expect(breakIt(page)).toBeFocused();
  await page.evaluate(() => {
    (window as unknown as Watched).__refuse = true;
    (window as unknown as Watched).__silence = true;
  });
  await expect(canvas(page)).toHaveCount(0, { timeout: RESTARTED_WITHIN });
  await expectStill(page);
  const link = page.getByRole('link', { name: 'Break it', exact: true });
  await expect(link).toHaveAttribute('href', '/lab');
  // The keyboard's focus stays on "Break it", whichever it is.
  await expect(link).toBeFocused();
  await expect(page.locator('button:visible')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('when the worker’s file will not load the page gives up, and stays as it was built', async ({
  page,
}) => {
  await page.addInitScript(WATCH_WORKER);
  await page.route(/\/_astro\/worker-[\w-]+\.js$/, (route) => route.abort());
  await page.goto('/');
  // Three tries, each worker ended, the last one too: a page that still waited would have the
  // last one running, and ask it every second whether it answers.
  const tries = () =>
    page.evaluate(() => {
      const { __made: made, __ended: ended } = window as unknown as Watched;
      return { made, ended };
    });
  await expect.poll(tries, { timeout: LIVE_WITHIN }).toEqual({ made: 3, ended: 3 });
  await page.waitForTimeout(1_500);
  expect(await tries()).toEqual({ made: 3, ended: 3 });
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
    const stands = await underButton(page);
    await breakIt(page).click();
    await expect(toLab(page)).toBeVisible();
    for (const control of [breakIt(page), pause(page), toLab(page)]) {
      const box = await control.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    }
    // The link came without moving the picture under the button.
    expect(await underButton(page)).toBe(stands);
    const scroll = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      view: document.documentElement.clientWidth,
    }));
    expect(scroll.page).toBeLessThanOrEqual(scroll.view);
  });
}

test('the live page has no detectable accessibility problem, before a cut and after three', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await liveHome(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await cutThree(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
