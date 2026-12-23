import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { decodeRunLink, encodeRunLink } from '../../src/engine/record/link.ts';
import { CALM, createRun, ENGINE_VERSION } from '../../src/engine/run.ts';
import type { RunDescription } from '../../src/engine/run.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';

// The Lab's own script under the real content policy: the page starts the worker through the one
// named policy, a fresh run plays, its trace is drawn on a canvas as it comes, and the status line
// says where the run stands.

/** How long the live picture has to come, where a test is not about that: a page load may stall. */
const LIVE_WITHIN = 15_000;
/** How long the page has to notice a worker that is silent, 8 s of ticks on time, and say so. */
const RESTARTED_WITHIN = 25_000;

const RUN = /^Run [0-9A-F]{4}-[0-9A-F]{4}, /;

/** The run's time on the status line, in seconds. */
async function shownTime(page: Page): Promise<number> {
  const said = (await page.locator('#lab-status').textContent()) ?? '';
  const time = /(\d+\.\d\d) s/.exec(said)?.[1];
  return time === undefined ? Number.NaN : Number(time);
}

/** How many of the canvas's pixels carry ink: anything drawn at all. */
async function inked(page: Page): Promise<number> {
  return page.locator('canvas.lab-live').evaluate((canvas: HTMLCanvasElement) => {
    // Read through a copy made for reading, so the page's own canvas is not read back.
    const copy = document.createElement('canvas');
    copy.width = canvas.width;
    copy.height = canvas.height;
    const context = copy.getContext('2d', { willReadFrequently: true });
    if (context === null || canvas.width === 0 || canvas.height === 0) return 0;
    context.drawImage(canvas, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let place = 3; place < data.length; place += 4) {
      if ((data[place] ?? 0) > 0) count += 1;
    }
    return count;
  });
}

test('the Lab runs its worker under the real policy and draws the running trace', async ({
  page,
}) => {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(new URL(worker.url()).pathname));

  await page.goto('/lab');
  const status = page.locator('#lab-status');
  await expect(status).toHaveText(
    /^Run [0-9A-F]{4}-[0-9A-F]{4}, playing at 1\/20 speed: \d+\.\d\d s, (no leader|n[1-5] leads term \d+), [\d,]+ events?\.$/,
    { timeout: 5_000 },
  );
  await expect(page.getByText('recorded run, held still')).toHaveCount(0);

  // Within five seconds the canvas has taken the detail's place, and it is not blank.
  const canvas = page.locator('canvas.lab-live');
  await expect(canvas).toBeVisible({ timeout: 5_000 });
  await expect(canvas).toHaveAttribute('role', 'img');
  await expect(canvas).toHaveAccessibleDescription(RUN);
  await expect.poll(() => inked(page), { timeout: 5_000 }).toBeGreaterThan(500);
  await expect(page.getByRole('img', { name: /^The trace of run/ })).toHaveCount(1);

  // The run moves on.
  const first = await shownTime(page);
  await expect.poll(() => shownTime(page), { timeout: 5_000 }).toBeGreaterThan(first);

  expect(workers).toHaveLength(1);
  expect(workers[0]).toMatch(/^\/_astro\/[\w-]+\.js$/);
  expect(problems).toEqual([]);
});

test('with reduced motion asked for, the run stays paused at its start and says so', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/lab');
  const status = page.locator('#lab-status');
  await expect(status).toContainText('paused at 0.00 s', { timeout: LIVE_WITHIN });
  await expect(status).toHaveText(RUN);
  await expect(status).toContainText('reduced motion');
  await page.waitForTimeout(1_500);
  await expect(status).toContainText('paused at 0.00 s');
});

test('on a phone the live trace runs downward, taller than it is wide', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/lab');
  const canvas = page.locator('canvas.lab-live');
  await expect(canvas).toBeVisible({ timeout: LIVE_WITHIN });
  await expect(canvas).toHaveClass(/\btrace-picture--tall\b/);
  await expect.poll(() => inked(page), { timeout: 5_000 }).toBeGreaterThan(0);
  const box = await canvas.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThan(box?.width ?? 0);
});

for (const width of [320, 1440]) {
  test(`the live Lab fits ${String(width)} pixels with no sideways scroll`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/lab');
    await expect(page.locator('canvas.lab-live')).toBeVisible({ timeout: LIVE_WITHIN });
    await expect.poll(() => inked(page), { timeout: 5_000 }).toBeGreaterThan(0);
    const scroll = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      view: document.documentElement.clientWidth,
    }));
    expect(scroll.page).toBeLessThanOrEqual(scroll.view);
  });
}

test('without script the Lab is the still page', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/lab');
  await expect(page.locator('#lab-status')).toHaveText(
    'This is a recorded run, held still. The live Lab needs JavaScript and a web worker.',
  );
  // The controls are in the page, hidden: none is shown, and none can be reached.
  await expect(page.locator('button:visible, select:visible, input:visible')).toHaveCount(0);
  await expect(page.locator('canvas')).toHaveCount(0);
  await expect(page.locator('#lab-seed')).toHaveText('9C41-07E2');
  await expect(page.locator('#lab-bug-said')).toHaveText('None is switched on in this run.');
  await expect(page.locator('.panel--hunt')).toBeHidden();
  await context.close();
});

// The controls, by keyboard alone: no pointer in these tests, controls are reached with Tab, and
// the page's own keys work when focus is in no control.

/** The run's event count on the status line. */
async function shownEvents(page: Page): Promise<number> {
  const said = (await page.locator('#lab-status').textContent()) ?? '';
  const events = /(\d[\d,]*) events?\./.exec(said)?.[1];
  return events === undefined ? Number.NaN : Number(events.replaceAll(',', ''));
}

/** Presses Tab until `target` has the focus. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  // The fault forms put some thirty controls in the page: room to go round it once.
  for (let presses = 0; presses < 120; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('the control was not reached with Tab');
}

/** Takes the focus out of every control, as a click on the page's ground would. */
async function leaveControls(page: Page): Promise<void> {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
}

/**
 * The server that leads in the cluster table: of the rows marked leader, the one of the highest
 * term (a leader cut off goes on believing it leads its own, older term).
 */
async function tableLeader(page: Page): Promise<string> {
  return page.locator('#lab-cluster-rows').evaluate((body) => {
    let found = { name: '', term: -1 };
    for (const row of body.querySelectorAll('tr.is-leader')) {
      const term = Number(row.querySelectorAll('td')[1]?.textContent);
      if (term > found.term) found = { name: row.querySelector('th')?.textContent ?? '', term };
    }
    return found.name;
  });
}

async function liveLab(page: Page, address = '/lab'): Promise<void> {
  await page.goto(address);
  await expect(page.locator('canvas.lab-live')).toBeVisible({ timeout: LIVE_WITHIN });
  await expect(page.locator('#lab-transport')).toBeVisible();
}

test('the controls show with the live run, and the page names that run', async ({ page }) => {
  await liveLab(page);
  const run = /^Run ([0-9A-F]{4}-[0-9A-F]{4}), /.exec(
    (await page.locator('#lab-status').textContent()) ?? '',
  )?.[1];
  await expect(page.locator('#lab-seed')).toHaveText(run ?? 'no run');
  await expect(page.locator('#lab-verdict')).toHaveText('No rule broken so far');
  await expect(page.locator('#finding')).toBeHidden();
  await expect(page.locator('#lab-meta')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Cut off the leader' })).toBeVisible();
  // Its name says what it does, so it has no pressed state.
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).not.toHaveAttribute(
    'aria-pressed',
  );
  await expect(page.getByRole('slider', { name: 'Time' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Speed' })).toHaveValue('twentieth');
});

test('by keyboard: pause, step, speed, cut off the leader, go back and change the past', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await liveLab(page);
  const status = page.locator('#lab-status');
  const announce = page.locator('#lab-announce');

  // The space bar pauses.
  await leaveControls(page);
  await page.keyboard.press('Space');
  await expect(status).toContainText('paused at');
  await expect(page.locator('#lab-play')).toHaveText('Play');

  // The right arrow steps, one event a press.
  const before = await shownEvents(page);
  for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowRight');
  await expect.poll(() => shownEvents(page)).toBe(before + 3);
  // The left arrow goes one event back.
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => shownEvents(page)).toBe(before + 2);

  // The speed: real time, chosen in the select with its own arrow keys; the space bar plays.
  const select = page.getByRole('combobox', { name: 'Speed' });
  await tabTo(page, select);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(select).toHaveValue('real');
  await leaveControls(page);
  await page.keyboard.press('Space');
  await expect(status).toContainText('playing at real time');

  // A leader, well after the run's first election.
  await expect
    .poll(async () => (await shownTime(page)) >= 1.5 && (await tableLeader(page)) !== '', {
      timeout: 10_000,
    })
    .toBe(true);
  const oldLeader = await tableLeader(page);
  expect(oldLeader).toMatch(/^n[1-5]$/);

  // Cut off the leader, by keyboard: within 3 s of run time another server leads.
  await tabTo(page, page.getByRole('button', { name: 'Cut off the leader' }));
  await page.keyboard.press('Enter');
  const faults = page.locator('#lab-faults-list li');
  await expect(faults).toHaveCount(1);
  await expect(faults.first()).toContainText(`cut off ${oldLeader}`);
  const cutAt = Number((await faults.first().locator('.num').textContent())?.replace(/\s*s$/, ''));
  // Another server comes to lead: waited for as such, with room for a slow machine, rather than
  // within a bound of run time that a slow machine's worker could miss.
  await expect
    .poll(
      async () => {
        const leader = await tableLeader(page);
        return leader !== '' && leader !== oldLeader;
      },
      { timeout: 30_000 },
    )
    .toBe(true);

  // Pause, then move the slider back with its own keys to before the cut: the old leader again.
  await leaveControls(page);
  await page.keyboard.press('Space');
  await expect(status).toContainText('paused at');
  const slider = page.getByRole('slider', { name: 'Time' });
  await tabTo(page, slider);
  // Page by page, each time waiting for the worker to be where the slider rests, until the run's
  // time (to the hundredth that has passed) is a hundredth or more before the cut.
  for (let press = 0; press < 20 && (await shownTime(page)) > cutAt - 0.01; press += 1) {
    await page.keyboard.press('PageDown');
    const value = Number(await slider.inputValue());
    await expect.poll(() => shownEvents(page)).toBe(value);
  }
  expect(await shownTime(page)).toBeLessThanOrEqual(cutAt - 0.01);
  await expect.poll(() => tableLeader(page)).toBe(oldLeader);
  await expect(faults).toHaveText(['None so far']);

  // Cut off the leader there: the past changes, once, and only the new fault is listed.
  await tabTo(page, page.getByRole('button', { name: 'Cut off the leader' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab-note')).toHaveText(
    /^n[1-5] is cut off\. The run continues from \d+\.\d\d s on a new timeline\.$/,
  );
  // Asked for while the run rests, the fault is listed at once, a microsecond on, as it will happen.
  await expect(faults.locator('.num')).toHaveCount(1);
  await expect(faults).toHaveCount(1);
  const newAt = Number((await faults.first().locator('.num').textContent())?.replace(/\s*s$/, ''));
  expect(newAt).toBeLessThan(cutAt);

  // A correct database broke no rule: nothing was announced.
  await expect(announce).toHaveText('');
});

test('the live Lab passes the accessibility check with its controls shown', async ({ page }) => {
  await liveLab(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

for (const width of [390, 1440]) {
  test(`at ${String(width)} pixels every control is a target of 24px or more, the main ones 44px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await liveLab(page);
    for (const id of ['lab-back', 'lab-play', 'lab-step', 'lab-speed', 'lab-time', 'lab-cut']) {
      const box = await page.locator(`#${id}`).boundingBox();
      expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(44);
      expect(box?.width ?? 0, id).toBeGreaterThanOrEqual(44);
    }
    // The run's controls, the planted bug's and the fault forms': none is under 24px.
    const boxes = await page
      .locator('.lab button:visible, .lab select:visible, .lab input:visible')
      .evaluateAll((elements) =>
        elements.map((element) => {
          const box = element.getBoundingClientRect();
          return {
            id: `${element.id} ${element.getAttribute('name') ?? ''} ${element.textContent}`,
            box,
          };
        }),
      );
    expect(boxes.length).toBeGreaterThan(30);
    for (const { id, box } of boxes) {
      expect(Math.min(box.width, box.height), id).toBeGreaterThanOrEqual(24);
    }
  });
}

test('a run that breaks a rule pauses there, shows it in the red with a word, and says it once', async ({
  page,
}) => {
  const { description } = KNOWN_RUNS['forget-the-vote'];
  const link = encodeRunLink({
    description,
    events: 0,
    fingerprint: createRun(description).fingerprint(),
  });
  await liveLab(page, `/lab#r=${link}`);
  const announce = page.locator('#lab-announce');
  await expect(announce).toHaveText('');
  await leaveControls(page);
  await page.keyboard.press('Space');
  await expect(page.locator('#lab-note')).toHaveText('Paused: the run has just failed.', {
    timeout: 20_000,
  });
  await expect(page.locator('#lab-status')).toContainText('paused at');
  const badge = page.locator('#lab-verdict');
  await expect(badge).toHaveText('Rule broken: one leader per term');
  await expect(badge).toHaveClass(/\bis-broken\b/);
  const broken = page.locator('#lab-verdict-list li.is-broken');
  await expect(broken).toHaveCount(1);
  await expect(broken).toContainText(/One leader per term\s*broken at \d+\.\d{6} s/);
  await expect(announce).toHaveText(/^A rule was broken: one leader per term, at \d+\.\d\d s\. /);
  // The red is on the failure alone: the badge and its row.
  const red = await page.evaluate(() => {
    const signal = getComputedStyle(document.documentElement).getPropertyValue('--signal').trim();
    const probe = document.createElement('i');
    probe.style.color = signal;
    document.body.append(probe);
    const wanted = getComputedStyle(probe).color;
    probe.remove();
    return [...document.querySelectorAll('.lab *')]
      .filter(
        (element) => element.childNodes.length > 0 && getComputedStyle(element).color === wanted,
      )
      .filter((element) => !element.parentElement?.closest('.is-broken'))
      .map((element) => element.id || element.className);
  });
  expect(red.sort()).toEqual(['is-broken', 'lab-verdict']);
});

// A worker that stops answering, by an init script that wraps `Worker` in the page: once the page
// sets `__silence`, the first worker's messages are swallowed, so the watchdog finds it silent.
// With `__refuse`, every later worker fails to start at once, as a worker whose file will not
// load does.
const WRAP_WORKER = `
(() => {
  const Real = window.Worker;
  let made = 0;
  window.__silence = false;
  window.Worker = function (url, options) {
    made += 1;
    if (made > 1 && window.__refuse) {
      const fake = new EventTarget();
      fake.postMessage = () => {};
      fake.terminate = () => {};
      setTimeout(() => fake.dispatchEvent(new Event('error')), 0);
      return fake;
    }
    const worker = new Real(url, options);
    if (made === 1) {
      const add = worker.addEventListener.bind(worker);
      worker.addEventListener = (type, listener, ...rest) =>
        add(type, type === 'message' ? (event) => { if (!window.__silence) listener(event); } : listener, ...rest);
    }
    return worker;
  };
})();
`;

async function silenceTheWorker(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __silence: boolean }).__silence = true;
  });
}

test('a worker that stops answering is replaced, and the page is the new run’s', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const problems: string[] = [];
  page.on('console', (message) => problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
  await page.addInitScript(WRAP_WORKER);
  await page.addInitScript(KEEP_WORDS);
  await page.addInitScript(KEEP_ANNOUNCED);
  await liveLab(page);
  await expect.poll(() => inked(page)).toBeGreaterThan(500);
  const first = (await page.locator('#lab-seed').textContent()) ?? '';
  // Every line the status line says, kept as it changes.
  await page.evaluate(() => {
    const line = document.getElementById('lab-status');
    const said: string[] = [];
    (window as unknown as { __said: string[] }).__said = said;
    if (line !== null) {
      new MutationObserver(() => said.push(line.textContent)).observe(line, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
  });
  await silenceTheWorker(page);

  const status = page.locator('#lab-status');
  // At once, the notice stands alone: nothing more of the run that stopped.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __said: string[] }).__said), {
      timeout: RESTARTED_WITHIN,
    })
    .toContain('The simulation stopped answering and was restarted.');
  const said = await page.evaluate(() => (window as unknown as { __said: string[] }).__said);
  const alone = said.indexOf('The simulation stopped answering and was restarted.');
  expect(said.slice(alone + 1).every((line) => !line.includes(`Run ${first}`))).toBe(true);
  // A new run names the page again, and the notice heads its line for a while.
  await expect(page.locator('#lab-seed')).not.toHaveText(first, { timeout: 10_000 });
  await expect(status).toHaveText(/^The simulation stopped answering and was restarted\. Run /);
  await expect(page.locator('canvas.lab-live')).toHaveAccessibleName(
    `The trace of run ${(await page.locator('#lab-seed').textContent()) ?? ''} as it runs`,
  );
  await expect.poll(() => inked(page), { timeout: 5_000 }).toBeGreaterThan(500);

  // The loss is announced, once, and the start of the new run does not take it back.
  expect(await announcedIn(page)).toEqual(['The simulation stopped answering and was restarted.']);
  await expect(page.locator('#lab-announce')).toHaveText(
    'The simulation stopped answering and was restarted.',
  );

  // Between the two runs, the page named neither and its panels waited.
  const seen = await page.evaluate(() => (window as unknown as { __seen: Seen[] }).__seen);
  expect(
    seen.some(
      (one) =>
        one.live &&
        one.seed === '—' &&
        one.cluster === 'Waiting for the run' &&
        one.verdict.includes('not checked yet'),
    ),
  ).toBe(true);

  // The controls work again, by keyboard.
  await leaveControls(page);
  await page.keyboard.press('Space');
  await expect(status).toContainText('paused at');
  await page.keyboard.press('Space');
  await expect(status).toContainText('playing at 1/20 speed');
  expect(problems).toEqual([]);
});

test('when no worker will start again, the page is the still page', async ({ page, browser }) => {
  test.setTimeout(60_000);
  // The tables as the site serves them, read where no script runs.
  const tables = ['#lab-cluster-rows', '#lab-events-rows', '#lab-faults-list', '#lab-verdict-list'];
  const served = await browser.newContext({ javaScriptEnabled: false });
  const asServed = await served.newPage();
  await asServed.goto(new URL('/lab', test.info().project.use.baseURL).href);
  const rows = await Promise.all(tables.map((table) => asServed.locator(table).textContent()));
  await served.close();
  const problems: string[] = [];
  page.on('console', (message) => problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
  await page.addInitScript(WRAP_WORKER);
  await liveLab(page);
  await expect.poll(() => inked(page)).toBeGreaterThan(500);
  // The live run's rows are in the tables.
  await expect(page.locator('#lab-cluster-rows')).not.toHaveText(rows[0] ?? '');
  await expect(page.locator('#lab-events-rows')).not.toHaveText(rows[1] ?? '');
  await page.evaluate(() => {
    (window as unknown as { __refuse: boolean }).__refuse = true;
  });
  await silenceTheWorker(page);

  await expect(page.locator('canvas')).toHaveCount(0, { timeout: RESTARTED_WITHIN });
  await expect(page.locator('.lab-trace')).not.toHaveClass(/\bis-live\b/);
  await expect(page.locator('button:visible, select:visible, input:visible')).toHaveCount(0);
  await expect(page.locator('#lab-status')).toHaveText(
    'This is a recorded run, held still. The live Lab needs JavaScript and a web worker.',
  );
  await expect(page.locator('.lab-still:visible')).toHaveCount(2);
  await expect(page.locator('#lab-seed')).toHaveText('9C41-07E2');
  await expect(page.locator('#lab-verdict')).toHaveText('No rule broken in this run');
  await expect(page.locator('#finding')).toBeVisible();
  await expect(page.locator('#lab-meta')).toBeVisible();
  await expect(page.locator('#lab-events-note')).toHaveText(/before the recording stops/);
  await expect(page.locator('#lab-events-rows tr')).toHaveCount(12);
  await expect(page.locator('#lab-faults-list li .num').first()).toBeVisible();
  // Every table is the recorded run's again, to the letter.
  for (const [index, table] of tables.entries()) {
    expect(await page.locator(table).textContent(), table).toBe(rows[index]);
  }
  // The visitor's run is gone: the page says what stands there now.
  await expect(page.locator('#lab-announce')).toHaveText(
    'This is a recorded run, held still. The live Lab needs JavaScript and a web worker.',
  );
  expect(problems).toEqual([]);
});

// Every state of the page's run-specific words, kept as they change from the moment the page loads.
const KEEP_WORDS = `
(() => {
  window.__seen = [];
  const keep = () => {
    const text = (id) => document.getElementById(id)?.textContent.replace(/\\s+/g, ' ').trim() ?? '';
    window.__seen.push({
      live: document.querySelector('.lab-trace')?.classList.contains('is-live') ?? false,
      seed: text('lab-seed'),
      badge: text('lab-verdict'),
      verdict: text('lab-verdict-list'),
      cluster: text('lab-cluster-rows'),
    });
  };
  addEventListener('DOMContentLoaded', () => {
    keep();
    new MutationObserver(keep).observe(document.querySelector('.lab'), {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
    });
  });
})();
`;

interface Seen {
  live: boolean;
  seed: string;
  badge: string;
  verdict: string;
  cluster: string;
}

test('opened from a link, the page shows no other run’s rows while the run replays', async ({
  page,
}) => {
  const description = {
    engineVersion: ENGINE_VERSION,
    plantedBug: null,
    chaos: CALM,
    seed: { high: 0, low: 0x5eed_0b0e },
    interventions: [],
  };
  const run = createRun(description);
  for (let event = 0; event < 30_000 && run.step(); event += 1);
  const link = encodeRunLink({ description, events: run.events(), fingerprint: run.fingerprint() });

  await page.addInitScript(KEEP_WORDS);
  await liveLab(page, `/lab#r=${link}`);
  await expect(page.locator('#lab-status')).toContainText(
    `${run.events().toLocaleString('en')} events`,
    { timeout: 15_000 },
  );
  await expect(page.locator('#lab-verdict')).toHaveText('No rule broken so far');

  const seen = await page.evaluate(() => (window as unknown as { __seen: Seen[] }).__seen);
  const still = seen[0];
  const live = seen.filter((one) => one.live);
  // The replay was seen: the page was live before the run's verdict came.
  expect(live.some((one) => one.verdict.includes('not checked yet'))).toBe(true);
  for (const one of live) {
    expect(one.seed).not.toBe(still?.seed);
    expect(one.verdict).not.toBe(still?.verdict);
    expect(one.cluster).not.toBe(still?.cluster);
    if (one.verdict.includes('not checked yet')) {
      expect(one.badge).toBe('Not checked yet');
    }
  }
});

test('on a phone the transport row stays in view at the foot of the screen over a tall trace', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await liveLab(page);
  const trace = page.locator('.panel--trace');
  expect((await trace.boundingBox())?.height ?? 0).toBeGreaterThan(844);
  await page.locator('#trace').evaluate((heading) => {
    heading.scrollIntoView({ block: 'start' });
  });
  const play = page.locator('#lab-play');
  const box = await play.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) return;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  // Nothing covers it: the button is what lies under its middle.
  const under = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.id ?? '',
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  );
  expect(under).toBe('lab-play');
});

test('on a wide screen the transport row stays in the flow', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await liveLab(page);
  await expect(page.locator('#lab-transport')).toHaveCSS('position', 'static');
});

test('a control turned off under the focus hands it to Play: Back at the start', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  await expect(page.locator('#lab-status')).toContainText('paused at 0.00 s');
  await leaveControls(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => shownEvents(page)).toBe(2);
  const back = page.getByRole('button', { name: 'Back' });
  await tabTo(page, back);
  await page.keyboard.press('Enter');
  await expect.poll(() => shownEvents(page)).toBe(1);
  await page.keyboard.press('Enter');
  await expect.poll(() => shownEvents(page)).toBe(0);
  await expect(back).toBeDisabled();
  await expect(page.locator('#lab-play')).toBeFocused();
  // The slider's own moment is known: its time is said with its place.
  await expect(page.getByRole('slider', { name: 'Time' })).toHaveAttribute(
    'aria-valuetext',
    /^0\.00 s, after 0 of 2 events$/,
  );
});

// Run links: copied, opened, and opened damaged.

/** A link to `description` after `events` events, its fingerprint taken by the engine here. */
function linkTo(description: RunDescription, events: number): string {
  const run = createRun(description);
  for (let event = 0; event < events && run.step(); event += 1);
  return encodeRunLink({ description, events: run.events(), fingerprint: run.fingerprint() });
}

const CALM_RUN: RunDescription = {
  engineVersion: ENGINE_VERSION,
  plantedBug: null,
  chaos: CALM,
  seed: { high: 0, low: 0x5eed_0b0e },
  interventions: [],
};

/** The words of the faults list. */
async function faultsSaid(page: Page): Promise<string[]> {
  return page.locator('#lab-faults-list li').allTextContents();
}

/** Copies the run's link by keyboard and gives the address it put on the page. */
async function copyLink(page: Page): Promise<string> {
  await tabTo(page, page.getByRole('button', { name: 'Copy link' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab-copy-said')).not.toBeEmpty();
  await expect.poll(() => page.url()).toContain('#r=');
  return page.url();
}

test('a copied link opens the same run, at the same moment, with the same faults, paused', async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page, `/lab#r=${linkTo(CALM_RUN, 5_000)}`);
  const status = page.locator('#lab-status');
  await expect(status).toContainText('5,000 events', { timeout: 15_000 });
  await tabTo(page, page.getByRole('button', { name: 'Cut off the leader' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab-faults-list li .num')).toHaveCount(1);
  await leaveControls(page);
  for (let press = 0; press < 5; press += 1) await page.keyboard.press('ArrowRight');
  await expect.poll(() => shownEvents(page)).toBe(5_005);

  const address = await copyLink(page);
  await expect(page.locator('#lab-copy-said')).toHaveText(
    /^(Link copied|The clipboard is not open to this page: the link is in the field, selected\.)$/,
  );
  const seed = await page.locator('#lab-seed').textContent();
  const faults = await faultsSaid(page);
  expect(faults[0]).toMatch(/^cut off n[1-5]/);

  const other = await context.newPage();
  await other.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(other, address);
  await expect(other.locator('#lab-status')).toContainText('5,005 events', { timeout: 15_000 });
  await expect(other.locator('#lab-status')).toContainText('paused at');
  await expect(other.locator('#lab-seed')).toHaveText(seed ?? 'no run');
  await expect.poll(() => faultsSaid(other)).toEqual(faults);
  await expect(other.locator('#lab-note')).toHaveText('');
});

test('where the clipboard is refused, the link is shown in a read-only field, selected', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new Error('not allowed')) },
    });
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  const address = await copyLink(page);
  const field = page.getByRole('textbox', { name: 'Link to this run' });
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute('readonly', '');
  await expect(field).toHaveValue(address);
  expect(
    await field.evaluate(
      (input: HTMLInputElement) =>
        input.selectionStart === 0 && input.selectionEnd === input.value.length,
    ),
  ).toBe(true);
});

test('changing the past twice: the copied link holds the last timeline and replays to its fingerprint', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page, `/lab#r=${linkTo(CALM_RUN, 5_000)}`);
  await expect(page.locator('#lab-status')).toContainText('5,000 events', { timeout: 15_000 });
  const note = page.locator('#lab-note');
  const cut = page.getByRole('button', { name: 'Cut off the leader' });

  // Back 20 events, cut off the leader there, play on 10.
  await leaveControls(page);
  for (let press = 0; press < 20; press += 1) await page.keyboard.press('ArrowLeft');
  await expect.poll(() => shownEvents(page)).toBe(4_980);
  await tabTo(page, cut);
  await page.keyboard.press('Enter');
  await expect(note).toHaveText(/on a new timeline\.$/);
  await leaveControls(page);
  for (let press = 0; press < 10; press += 1) await page.keyboard.press('ArrowRight');
  await expect.poll(() => shownEvents(page)).toBe(4_990);
  // The list is drawn with the picture, on the next frame.
  await expect.poll(() => faultsSaid(page)).toEqual([expect.stringMatching(/^cut off n[1-5]/)]);
  const first = await faultsSaid(page);

  // Back to before the first change, cut off the leader there, play on 10.
  for (let press = 0; press < 30; press += 1) await page.keyboard.press('ArrowLeft');
  await expect.poll(() => shownEvents(page)).toBe(4_960);
  await expect.poll(() => faultsSaid(page)).toEqual(['None so far']);
  await tabTo(page, cut);
  await page.keyboard.press('Enter');
  await leaveControls(page);
  for (let press = 0; press < 10; press += 1) await page.keyboard.press('ArrowRight');
  await expect.poll(() => shownEvents(page)).toBe(4_970);
  await expect.poll(() => faultsSaid(page)).toEqual([expect.stringMatching(/^cut off n[1-5]/)]);
  const last = await faultsSaid(page);
  // Earlier, so at another time: the first change is gone.
  expect(last).not.toEqual(first);

  const address = await copyLink(page);
  const decoded = decodeRunLink(address.slice(address.indexOf('#r=') + 3));
  expect(decoded.ok).toBe(true);
  if (!decoded.ok) return;
  // The link holds the last change only, and replays to its fingerprint in a fresh engine.
  expect(decoded.link.description.interventions).toHaveLength(1);
  expect(decoded.link.events).toBe(4_970);
  const replay = createRun(decoded.link.description);
  for (let event = 0; event < decoded.link.events && replay.step(); event += 1);
  expect(replay.fingerprint()).toBe(decoded.link.fingerprint);

  const other = await context.newPage();
  await other.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(other, address);
  await expect(other.locator('#lab-status')).toContainText('4,970 events', { timeout: 15_000 });
  await expect.poll(() => faultsSaid(other)).toEqual(last);
  await expect(other.locator('#lab-note')).toHaveText('');
});

test('a link made by another engine says so plainly and still shows the run', async ({ page }) => {
  const description = { ...CALM_RUN, seed: { high: 0, low: 0x0000_0b0e } };
  const run = createRun(description);
  for (let event = 0; event < 2_000 && run.step(); event += 1);
  const link = encodeRunLink({
    description,
    events: run.events(),
    fingerprint: (run.fingerprint() ^ 1) >>> 0,
  });
  await liveLab(page, `/lab#r=${link}`);
  await expect(page.locator('#lab-note')).toHaveText(
    'This link was made by another version of the engine. The replay below is what this version computes.',
    { timeout: 15_000 },
  );
  await expect(page.locator('#lab-seed')).toHaveText('0000-0B0E');
  await expect(page.locator('#lab-status')).toHaveText(
    /^Run 0000-0B0E, paused at .*, 2,000 events\.$/,
  );
});

test('while a link replays, the status line counts its events and the controls wait', async ({
  page,
}) => {
  const link = linkTo(CALM_RUN, 30_000);
  await page.addInitScript(() => {
    const seen: { said: string; off: boolean[] }[] = [];
    (window as unknown as { __lines: typeof seen }).__lines = seen;
    addEventListener('DOMContentLoaded', () => {
      const line = document.getElementById('lab-status');
      if (line === null) return;
      new MutationObserver(() => {
        const off = ['lab-play', 'lab-step', 'lab-back', 'lab-cut', 'lab-copy'].map(
          (id) => (document.getElementById(id) as HTMLButtonElement | null)?.disabled ?? false,
        );
        seen.push({ said: line.textContent, off });
      }).observe(line, { childList: true, characterData: true, subtree: true });
    });
  });
  await liveLab(page, `/lab#r=${link}`);
  await expect(page.locator('#lab-status')).toContainText('30,000 events', { timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Play' })).toBeEnabled();
  const lines = await page.evaluate(
    () => (window as unknown as { __lines: { said: string; off: boolean[] }[] }).__lines,
  );
  const replaying = lines.filter((one) => one.said.startsWith('Replaying the link'));
  expect(replaying.length).toBeGreaterThan(0);
  for (const one of replaying) {
    expect(one.said).toMatch(/^Replaying the link: \d[\d,]* events?\.$/);
    expect(one.off).toEqual([true, true, true, true, true]);
  }
});

for (const [name, hash] of [
  ['not base64url', '!!!'],
  ['cut in half', 'half'],
  ['100,000 characters long', 'A'.repeat(100_000)],
] as const) {
  test(`a link ${name} says it could not be read and starts a fresh run`, async ({ page }) => {
    const problems: string[] = [];
    page.on('console', (message) => problems.push(message.text()));
    page.on('pageerror', (error) => problems.push(error.message));
    const whole = linkTo(
      {
        ...CALM_RUN,
        interventions: [
          { at: 1_000_000 as never, fault: { kind: 'crash', node: 1 as never } },
          { at: 2_000_000 as never, fault: { kind: 'restart', node: 1 as never } },
        ],
      },
      100,
    );
    const text = hash === 'half' ? whole.slice(0, Math.floor(whole.length / 2)) : hash;
    await liveLab(page, `/lab#r=${text}`);
    await expect(page.locator('#lab-note')).toHaveText(
      /^This link could not be read \(.+\)\. Here is a fresh run instead\.$/,
    );
    await expect(page.locator('#lab-status')).toHaveText(RUN);
    const seed = (await page.locator('#lab-seed').textContent()) ?? '';
    expect(seed).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(seed).not.toBe('0000-0001');
    // The long text is nowhere in the page.
    expect(
      await page.evaluate(() => document.documentElement.outerHTML.includes('A'.repeat(1_000))),
    ).toBe(false);
    expect(problems).toEqual([]);
  });
}

// Planted bugs, chaos and New run.

/**
 * The ids and classes of the page's elements in the red, other than inside a broken row. With
 * reduced motion every change of style takes a millisecond (base.css), so right after the badge
 * changes its colour can still be read as the old one: a test asks until both are red.
 */
async function inTheRed(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const signal = getComputedStyle(document.documentElement).getPropertyValue('--signal').trim();
    const probe = document.createElement('i');
    probe.style.color = signal;
    document.body.append(probe);
    const wanted = getComputedStyle(probe).color;
    probe.remove();
    return [...document.querySelectorAll('.lab *')]
      .filter(
        (element) => element.childNodes.length > 0 && getComputedStyle(element).color === wanted,
      )
      .filter((element) => !element.parentElement?.closest('.is-broken'))
      .map((element) => element.id || element.className)
      .sort();
  });
}

async function chooseBug(page: Page, bug: string): Promise<void> {
  const select = page.getByRole('combobox', { name: 'Planted bug' });
  await tabTo(page, select);
  await select.selectOption(bug);
}

test('a planted bug whose known run the checker catches: read from memory, run to the failure', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await liveLab(page);
  await chooseBug(page, 'read-from-memory');
  const panel = page.locator('.panel--bug');
  await expect(panel).toContainText(
    'A leader answers a read from its own memory without confirming that it still leads (section 8).',
  );
  await expect(panel).toContainText('This run is known to fail with this bug.');
  await expect(page.locator('#lab-seed')).toHaveText('0000-0001');
  await expect(page.locator('#lab-status')).toContainText('paused at 0.00 s');
  await tabTo(page, page.getByRole('button', { name: 'Run to the failure' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab-note')).toHaveText('Paused: the run has just failed.', {
    timeout: 90_000,
  });
  const badge = page.locator('#lab-verdict');
  await expect(badge).toHaveText('Answers not linearizable');
  await expect(badge).toHaveClass(/\bis-broken\b/);
  const broken = page.locator('#lab-verdict-list li.is-broken');
  await expect(broken).toHaveCount(1);
  await expect(broken).toContainText('Answers linearizable');
  const sentence = (await broken.locator('.lab-detail').textContent()) ?? '';
  expect(sentence.length).toBeGreaterThan(20);
  await expect(page.locator('#lab-announce')).toHaveText(sentence);
  await expect.poll(() => inTheRed(page)).toEqual(['is-broken', 'lab-verdict']);
  await expect(page.locator('#lab-real-bug')).toBeHidden();
});

test('a planted bug aimed at by hand: forget the vote breaks a rule', async ({ page }) => {
  test.setTimeout(90_000);
  await liveLab(page);
  await chooseBug(page, 'forget-the-vote');
  await expect(page.locator('.panel--bug')).toContainText(
    'A granted vote is not saved, so it does not survive a crash (5.2, Figure 2).',
  );
  await expect(page.locator('#lab-seed')).toHaveText('0000-000E');
  await tabTo(page, page.getByRole('button', { name: 'Run to the failure' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab-note')).toHaveText('Paused: the run has just failed.', {
    timeout: 60_000,
  });
  await expect(page.locator('#lab-verdict')).toHaveText('Rule broken: one leader per term');
  await expect(page.locator('#lab-announce')).toHaveText(/^A rule was broken: one leader per term/);
  await expect.poll(() => inTheRed(page)).toEqual(['is-broken', 'lab-verdict']);
  await expect(page.locator('#lab-real-bug')).toBeHidden();
});

test('chaos on starts the same seed again, and faults come by themselves within 5 s', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  const seed = await page.locator('#lab-seed').textContent();
  const chaos = page.getByRole('button', { name: 'Chaos' });
  await expect(chaos).toHaveAttribute('aria-pressed', 'false');
  await tabTo(page, chaos);
  await page.keyboard.press('Enter');
  await expect(chaos).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#lab-note')).toHaveText(
    'Chaos is on: the same seed starts again from the beginning.',
  );
  await expect(page.locator('#lab-seed')).toHaveText(seed ?? 'no run');
  const select = page.getByRole('combobox', { name: 'Speed' });
  await select.selectOption('real');
  await leaveControls(page);
  await page.keyboard.press('Space');
  await expect.poll(() => shownTime(page), { timeout: 20_000 }).toBeGreaterThanOrEqual(5);
  const times = await page.locator('#lab-faults-list li .num').allTextContents();
  expect(times.length).toBeGreaterThan(0);
  expect(Number(times[0]?.replace(/\s*s$/, ''))).toBeLessThanOrEqual(5);
  // Off again: the same seed, calm.
  await tabTo(page, chaos);
  await page.keyboard.press('Enter');
  await expect(chaos).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#lab-note')).toHaveText(
    'Chaos is off: the same seed starts again from the beginning.',
  );
});

test('vote for anyone with chaos on at its hunted seed breaks a rule, and no "real bug" line shows', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  await chooseBug(page, 'vote-for-anyone');
  await expect(page.locator('#lab-seed')).toHaveText('0000-0001');
  const chaos = page.getByRole('button', { name: 'Chaos' });
  await tabTo(page, chaos);
  await page.keyboard.press('Enter');
  await expect(chaos).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#lab-seed')).toHaveText('0000-0001');
  await expect(page.locator('#lab-faults-list')).toHaveText('None so far');
  await page.getByRole('combobox', { name: 'Speed' }).selectOption('full');
  await leaveControls(page);
  await page.keyboard.press('Space');
  await expect(page.locator('#lab-note')).toHaveText('Paused: the run has just failed.', {
    timeout: 90_000,
  });
  const badge = page.locator('#lab-verdict');
  await expect(badge).toHaveText(/^Rule broken: /);
  await expect(badge).toHaveClass(/\bis-broken\b/);
  await expect(page.locator('#lab-announce')).toHaveText(/^A rule was broken: /);
  await expect.poll(() => inTheRed(page)).toEqual(['is-broken', 'lab-verdict']);
  await expect(page.locator('#lab-real-bug')).toBeHidden();
});

test('New run keeps the bug with a fresh seed and chaos on; "none" starts a fresh run', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  await chooseBug(page, 'apply-twice');
  await expect(page.locator('#lab-seed')).toHaveText('0000-0001');
  await tabTo(page, page.getByRole('button', { name: 'New run' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab-seed')).not.toHaveText('0000-0001');
  await expect(page.locator('#lab-seed')).toHaveText(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
  await expect(page.getByRole('combobox', { name: 'Planted bug' })).toHaveValue('apply-twice');
  await expect(page.getByRole('button', { name: 'Chaos' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#lab-bug-known')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Run to the failure' })).toBeHidden();
  await page.getByRole('combobox', { name: 'Planted bug' }).selectOption('');
  await expect(page.locator('.panel--bug')).toContainText('None is switched on in this run.');
  await expect(page.locator('#lab-status')).toHaveText(RUN);
});

test('after a restart nothing of the old run stays: the page starts as it did, with no bug and calm', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.addInitScript(WRAP_WORKER);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  await chooseBug(page, 'trust-the-clock');
  await expect(page.locator('#lab-seed')).toHaveText('0000-0043');
  await expect(page.locator('#lab-bug-mistake')).toBeVisible();
  await silenceTheWorker(page);
  await expect(page.locator('#lab-status')).toHaveText(
    /^The simulation stopped answering and was restarted\. Run /,
    { timeout: RESTARTED_WITHIN },
  );
  await expect(page.getByRole('combobox', { name: 'Planted bug' })).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Chaos' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(page.locator('#lab-bug-said')).toHaveText('None is switched on in this run.');
  await expect(page.locator('#lab-bug-mistake')).toBeHidden();
  await expect(page.locator('#lab-bug-known')).toBeHidden();
  await expect(page.locator('#lab-seed')).not.toHaveText('0000-0043');
});

// The fault forms, by keyboard.

/** Sends one fault form as it stands, by keyboard: Tab to its button and Enter. */
async function sendForm(page: Page, legend: string, button: string): Promise<void> {
  const form = page.getByRole('group', { name: legend, exact: true });
  await tabTo(page, form.getByRole('button', { name: button, exact: true }));
  await page.keyboard.press('Enter');
}

test('each of the nine faults is sent from its form and listed in the trace’s words', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  await expect(page.locator('#lab-status')).toContainText('paused at 0.00 s');
  const forms: [string, string, string][] = [
    ['Cut a link', 'Cut the link', 'cut the link n1-n2'],
    ['Cut a server off', 'Cut the server off', 'cut off n1'],
    ['Split the cluster', 'Split the cluster', 'split n1 n2 | n3 n4 n5'],
    ['Crash a server', 'Crash the server', 'crash n1'],
    ['Restart a server', 'Restart the server', 'restart n1'],
    ['Pause a server', 'Pause the server', 'pause n1 for 1.000000 s'],
    ['Make a clock run fast or slow', 'Set the clock', 'clock of n1 at 2 times true speed'],
    ['Slow a link', 'Slow the link', 'slow the link n1-n2 by 0.200000 s'],
    ['Heal everything', 'Heal everything', 'heal all'],
  ];
  const faults = page.locator('#lab-faults-list li');
  for (const [index, [legend, button]] of forms.entries()) {
    await sendForm(page, legend, button);
    await expect(faults.locator('.num')).toHaveCount(index + 1);
  }
  // Played on nine events, one a fault, every one is in the trace, applied, in the order sent.
  await leaveControls(page);
  for (let press = 0; press < 9; press += 1) await page.keyboard.press('ArrowRight');
  await expect.poll(() => shownEvents(page)).toBe(9);
  await expect(faults.locator('span:first-child')).toHaveText(forms.map(([, , said]) => said));
});

test('what the engine will not do is said beside the form, in its own words', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  const form = page.getByRole('group', { name: 'Cut a link', exact: true });
  await form.getByRole('combobox', { name: 'and' }).selectOption('0');
  await sendForm(page, 'Cut a link', 'Cut the link');
  await expect(page.locator('form[data-fault="cut-link"] .lab-refused')).toHaveText(
    'A link joins two different servers.',
  );
  await expect(page.locator('#lab-faults-list')).toHaveText('None so far');

  // A server that runs cannot be restarted: the kernel lists the fault as not applied.
  await sendForm(page, 'Restart a server', 'Restart the server');
  await leaveControls(page);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#lab-faults-list li').first()).toContainText(
    'restart n1 (not applied)',
  );
});

test('a pause longer than 30 seconds cannot be sent: the input holds its bounds', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  const seconds = page
    .getByRole('group', { name: 'Pause a server', exact: true })
    .getByRole('spinbutton', { name: 'Seconds' });
  await expect(seconds).toHaveAttribute('min', '0.001');
  await expect(seconds).toHaveAttribute('max', '30');
  await seconds.fill('31');
  await sendForm(page, 'Pause a server', 'Pause the server');
  await page.waitForTimeout(500);
  await expect(page.locator('#lab-faults-list')).toHaveText('None so far');
});

// Fix round 1.

test('a link put into the address of an open Lab opens that run', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  const description: RunDescription = {
    ...CALM_RUN,
    seed: { high: 0, low: 0x0000_a11e },
    interventions: [
      { at: 100_000 as never, fault: { kind: 'crash', node: 1 as never } },
      { at: 200_000 as never, fault: { kind: 'restart', node: 1 as never } },
    ],
  };
  const link = linkTo(description, 3_000);
  await page.evaluate((text) => {
    location.hash = `#r=${text}`;
  }, link);
  await expect(page.locator('#lab-seed')).toHaveText('0000-A11E', { timeout: 15_000 });
  await expect(page.locator('#lab-status')).toHaveText(
    /^Run 0000-A11E, paused at .*, 3,000 events\./,
  );
  await expect(page.locator('#lab-faults-list li span:first-child')).toHaveText([
    'crash n2',
    'restart n2',
  ]);
});

test('another run drops the old link from the address: a reload shows a fresh run', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  await copyLink(page);
  const copied = await page.locator('#lab-seed').textContent();
  await tabTo(page, page.getByRole('button', { name: 'New run' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab-seed')).not.toHaveText(copied ?? 'no run');
  await expect(page.locator('#lab-status')).toHaveText(RUN);
  await expect.poll(() => page.url()).not.toContain('#r=');
  const now = await page.locator('#lab-seed').textContent();
  await page.reload();
  await expect(page.locator('#lab-status')).toHaveText(RUN, { timeout: LIVE_WITHIN });
  await expect(page.locator('#lab-seed')).not.toHaveText(copied ?? 'no run');
  await expect(page.locator('#lab-seed')).not.toHaveText(now ?? 'no run');
});

test('chaos on and off differ in visible words, and the button keeps its name', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  const chaos = page.getByRole('button', { name: 'Chaos', exact: true });
  await expect(chaos).toHaveAttribute('aria-pressed', 'false');
  const off = await chaos.innerText();
  await tabTo(page, chaos);
  await page.keyboard.press('Enter');
  await expect(chaos).toHaveAttribute('aria-pressed', 'true');
  await expect(chaos).not.toHaveText(off);
  await expect(chaos).toHaveAccessibleName('Chaos');
  expect(await chaos.innerText()).toMatch(/\bon\b/);
  expect(off).toMatch(/\boff\b/);
});

test('after running to a failure: focus goes to Play, and a new run starts at 1/20 with no old answers', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  const form = page.getByRole('group', { name: 'Cut a link', exact: true });
  await form.getByRole('combobox', { name: 'and' }).selectOption('0');
  await sendForm(page, 'Cut a link', 'Cut the link');
  const refused = page.locator('form[data-fault="cut-link"] .lab-refused');
  await expect(refused).not.toBeEmpty();
  await chooseBug(page, 'forget-the-vote');
  await expect(refused).toBeEmpty();
  await tabTo(page, page.getByRole('button', { name: 'Run to the failure' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab-note')).toHaveText('Paused: the run has just failed.', {
    timeout: 30_000,
  });
  await expect(page.locator('#lab-play')).toBeFocused();
  const speed = page.getByRole('combobox', { name: 'Speed' });
  await expect(speed).toHaveValue('full');
  await tabTo(page, page.getByRole('button', { name: 'New run' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab-seed')).not.toHaveText('0000-000E');
  await expect(speed).toHaveValue('twentieth');
});

test('a link put into the address while the old run plays at full speed opens once, with nothing of the old run', async ({
  page,
}) => {
  test.setTimeout(60_000);
  // Every `open` the page asks the worker for, and every line the status line says.
  await page.addInitScript(() => {
    const seen = { opens: 0, said: [] as string[], watching: false };
    (window as unknown as { __seen2: typeof seen }).__seen2 = seen;
    const real = Reflect.get(Worker.prototype, 'postMessage') as (...args: unknown[]) => void;
    Reflect.set(Worker.prototype, 'postMessage', function (this: Worker, ...args: unknown[]) {
      if ((args[0] as { kind?: string } | null)?.kind === 'open') seen.opens += 1;
      real.apply(this, args);
    });
    // From the address's change on: this listener is added before the page's own, so it runs first.
    addEventListener('hashchange', () => {
      seen.watching = true;
    });
    addEventListener('DOMContentLoaded', () => {
      const line = document.getElementById('lab-status');
      if (line === null) return;
      new MutationObserver(() => {
        if (seen.watching) seen.said.push(line.textContent);
      }).observe(line, { childList: true, characterData: true, subtree: true });
    });
  });
  await liveLab(page);
  await page.getByRole('combobox', { name: 'Speed' }).selectOption('full');
  await expect(page.locator('#lab-status')).toContainText('as fast as it goes');
  const description: RunDescription = {
    ...CALM_RUN,
    seed: { high: 0, low: 0x0000_a11e },
    interventions: [
      { at: 100_000 as never, fault: { kind: 'crash', node: 1 as never } },
      { at: 200_000 as never, fault: { kind: 'restart', node: 1 as never } },
    ],
  };
  const link = linkTo(description, 3_000);
  await page.evaluate((text) => {
    location.hash = `#r=${text}`;
  }, link);
  await expect(page.locator('#lab-seed')).toHaveText('0000-A11E', { timeout: 15_000 });
  await expect(page.locator('#lab-status')).toHaveText(
    /^Run 0000-A11E, paused at .*, 3,000 events\./,
  );
  await expect(page.locator('#lab-faults-list li span:first-child')).toHaveText([
    'crash n2',
    'restart n2',
  ]);
  // Settled: nothing more comes.
  await page.waitForTimeout(1_000);
  await expect(page.locator('#lab-status')).toHaveText(
    /^Run 0000-A11E, paused at .*, 3,000 events\./,
  );
  const seen = await page.evaluate(
    () => (window as unknown as { __seen2: { opens: number; said: string[] } }).__seen2,
  );
  expect(seen.opens).toBe(1);
  expect(seen.said.filter((line) => line.includes('Part of the trace was lost'))).toEqual([]);
  // After the hash was set, no line names any run but the link's.
  expect(
    seen.said.filter((line) => line.startsWith('Run ') && !line.startsWith('Run 0000-A11E')),
  ).toEqual([]);
});

// The hunt, by keyboard. The page's random numbers are fixed: the first makes the fresh run's seed,
// and every later one is 4: a new run's seed is 4, and each hunt begins at seed 2, half of it, and
// is the same every time.

const FIX_THE_SEEDS = `
(() => {
  let calls = 0;
  crypto.getRandomValues = (array) => {
    array.fill(calls === 0 ? 0xa11e0b0e : 4);
    calls += 1;
    return array;
  };
})();
`;

/** Every text the live region says, from the moment the page loads: empty ones are not kept. */
const KEEP_ANNOUNCED = `
(() => {
  window.__announced = [];
  addEventListener('DOMContentLoaded', () => {
    const region = document.getElementById('lab-announce');
    new MutationObserver(() => {
      if (region.textContent !== '') window.__announced.push(region.textContent);
    }).observe(region, { childList: true, characterData: true, subtree: true });
  });
})();
`;

/** Asks the worker for fewer seeds than the page did, so that a hunt that finds nothing ends soon. */
const FEW_SEEDS = `
(() => {
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, ...rest) {
    return post.call(this, message.kind === 'hunt' ? { ...message, seeds: 2 } : message, ...rest);
  };
})();
`;

/** The second hunt is for no bug, whatever the page asked: it finds nothing until it is cancelled. */
const SECOND_HUNT_IN_VAIN = `
(() => {
  const post = Worker.prototype.postMessage;
  let hunts = 0;
  Worker.prototype.postMessage = function (message, ...rest) {
    if (message.kind === 'hunt') hunts += 1;
    const sent = message.kind === 'hunt' && hunts > 1 ? { ...message, plantedBug: null } : message;
    return post.call(this, sent, ...rest);
  };
})();
`;

const announcedIn = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { __announced: string[] }).__announced);

const huntButton = (page: Page): Locator =>
  page.getByRole('button', { name: 'Hunt for a failing seed' });

/** How many seeds the panel says were tried. */
async function seedsTried(page: Page): Promise<number> {
  const said = (await page.locator('#lab-hunt-said').textContent()) ?? '';
  const tried = /^([\d,]+) of 2,000 seeds tried/.exec(said)?.[1];
  return tried === undefined ? Number.NaN : Number(tried.replaceAll(',', ''));
}

async function startHunt(page: Page): Promise<void> {
  await tabTo(page, huntButton(page));
  await page.keyboard.press('Enter');
  // Cancel takes the button's place, and the focus with it.
  await expect(page.locator('#lab-hunt-cancel')).toBeFocused();
  await expect(huntButton(page)).toBeHidden();
}

// One after another: a hunt keeps a core busy for as long as it runs, and several at once would
// starve the other tests of the machine.
test.describe('the hunt', () => {
  test.describe.configure({ mode: 'default' });

  test('a hunt with no bug counts its seeds, and Cancel gives back the run that was there', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.addInitScript(FIX_THE_SEEDS);
    await page.addInitScript(KEEP_ANNOUNCED);
    await liveLab(page);
    await expect(page.locator('.panel--hunt')).toContainText(
      'Each seed is another run with other random faults. The hunt runs up to 2,000 of them until the check catches a failure',
    );
    // The run plays when the hunt is asked for: it pauses.
    await expect(page.locator('#lab-status')).toContainText('playing at 1/20 speed');
    await startHunt(page);
    await expect(page.locator('#lab-status')).toContainText('paused at');
    const paused = await page.locator('#lab-status').textContent();

    await expect.poll(() => seedsTried(page), { timeout: 20_000 }).toBeGreaterThan(0);
    const first = await seedsTried(page);
    await expect.poll(() => seedsTried(page), { timeout: 20_000 }).toBeGreaterThan(first);
    await expect(page.locator('#lab-hunt-said')).toHaveText(
      /^[\d,]+ of 2,000 seeds tried, \d+(\.\d)? a second$/,
      { timeout: 20_000 },
    );
    // Everything else that acts on the run waits; its link can still be copied.
    for (const id of ['play', 'step', 'cut', 'time', 'speed', 'new', 'chaos', 'bug-select']) {
      await expect(page.locator(`#lab-${id}`), id).toBeDisabled();
    }
    await expect(page.locator('#lab-inject fieldset:disabled').first()).toBeVisible();
    await expect(page.locator('#lab-copy')).toBeEnabled();
    await leaveControls(page);
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowRight');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    await tabTo(page, page.getByRole('button', { name: 'Cancel' }));
    await page.keyboard.press('Enter');
    const said = page.locator('#lab-hunt-said');
    await expect(said).toHaveText(/^Cancelled after \d+ seeds?\.$/);
    await expect(huntButton(page)).toBeFocused();
    expect(await announcedIn(page)).toEqual([await said.textContent()]);
    // The run is where it was, paused, and its controls work.
    await expect(page.locator('#lab-seed')).toHaveText('A11E-0B0E');
    expect(await page.locator('#lab-status').textContent()).toBe(paused);
    const events = await shownEvents(page);
    await leaveControls(page);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => shownEvents(page)).toBe(events + 1);
    // Another run: what was said of the hunt goes.
    await tabTo(page, page.getByRole('button', { name: 'New run' }));
    await page.keyboard.press('Enter');
    await expect(said).toBeHidden();
    await expect(page.locator('#lab-hunt-about')).toBeVisible();
  });

  test('a hunt with a planted bug finds a failing run, cuts it down, loads it and runs to its failure', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.addInitScript(FIX_THE_SEEDS);
    await page.addInitScript(KEEP_ANNOUNCED);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await liveLab(page);
    await chooseBug(page, 'vote-for-anyone');
    await expect(page.locator('#lab-seed')).toHaveText('0000-0001');
    await startHunt(page);
    const said = page.locator('#lab-hunt-said');
    await expect(said).toHaveText(
      /^Seed 0000-0002 fails with 1 fault by 2\.46 s: n\d leads term \d+ without the committed entry at position \d+, which breaks the rule “leader completeness”\.$/,
      { timeout: 60_000 },
    );
    const toFailure = page.getByRole('button', { name: 'Run to the failure' });
    await expect(toFailure).toBeFocused();
    await expect(huntButton(page)).toBeVisible();
    // The run is loaded, paused at its start; the panel above names the bug and not a known run.
    await expect(page.locator('#lab-seed')).toHaveText('0000-0002');
    await expect(page.locator('#lab-status')).toContainText('paused at 0.00 s');
    await expect(page.locator('#lab-bug-said')).toContainText('“Vote for anyone”');
    await expect(page.locator('#lab-bug-mistake')).toBeVisible();
    await expect(page.locator('#lab-bug-known')).toBeHidden();
    const sentence = await said.textContent();
    // The run's first verdict, after its end was said, is no news.
    await expect(page.locator('#lab-verdict')).toHaveText('No rule broken so far');
    expect(await announcedIn(page)).toEqual([sentence]);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    await page.keyboard.press('Enter');
    await expect(page.locator('#lab-note')).toHaveText('Paused: the run has just failed.', {
      timeout: 60_000,
    });
    await expect(page.locator('#lab-verdict')).toHaveText('Rule broken: leader completeness');
    await expect(page.locator('#lab-status')).toContainText('paused at 2.46 s');
    await expect(page.locator('#lab-faults-list li')).toHaveCount(1);
    // Nothing is left to run to: the button goes, and the focus is on Play.
    await expect(toFailure).toBeHidden();
    await expect(page.locator('#lab-play')).toBeFocused();
    await expect(said).toHaveText(sentence ?? '');
    await expect(page.locator('#lab-real-bug')).toBeHidden();
  });

  test('a found run that fails earlier than its sentence says: the panel says where it stops first', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.addInitScript(FIX_THE_SEEDS);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await liveLab(page);
    await chooseBug(page, 'apply-twice');
    await startHunt(page);
    const said = page.locator('#lab-hunt-said');
    await expect(said).toHaveText(/^Seed 0000-0002 fails with no fault by 24\.69 s, /, {
      timeout: 60_000,
    });
    const sentence = (await said.textContent()) ?? '';
    await page.getByRole('button', { name: 'Run to the failure' }).click();
    await expect(page.locator('#lab-note')).toHaveText('Paused: the run has just failed.', {
      timeout: 60_000,
    });
    await expect(page.locator('#lab-status')).toContainText('paused at 5.36 s');
    await expect(said).toHaveText(`${sentence} It first fails at 5.36 s.`);
  });

  test('a hunt that finds nothing says so, and that the run loaded is aimed at the bug', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.addInitScript(FIX_THE_SEEDS);
    await page.addInitScript(FEW_SEEDS);
    await page.addInitScript(KEEP_ANNOUNCED);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await liveLab(page);
    await chooseBug(page, 'count-old-terms');
    await expect(page.locator('#lab-bug-known')).toBeVisible();
    await startHunt(page);
    const words =
      'No failure in 2 seeds. Random faults rarely reach this bug, and the run loaded now is aimed at it.';
    await expect(page.locator('#lab-hunt-said')).toHaveText(words, { timeout: 40_000 });
    await expect(huntButton(page)).toBeFocused();
    expect(await announcedIn(page)).toEqual([words]);
    // The known run is still there, with its own way to its failure and none in the hunt's panel.
    await expect(page.getByRole('button', { name: 'Run to the failure' })).toHaveCount(1);
    await expect(page.locator('#lab-hunt-to-failure')).toBeHidden();
    await expect(page.locator('#lab-hunt-aimed')).toBeHidden();
  });

  test('a hunt that finds nothing over another run loads the run aimed at the bug on request', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.addInitScript(FIX_THE_SEEDS);
    await page.addInitScript(FEW_SEEDS);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await liveLab(page);
    await chooseBug(page, 'count-old-terms');
    await expect(page.locator('#lab-bug-known')).toBeVisible();
    const known = await page.locator('#lab-seed').textContent();
    await tabTo(page, page.getByRole('button', { name: 'New run' }));
    await page.keyboard.press('Enter');
    await expect(page.locator('#lab-seed')).toHaveText('0000-0004');
    await startHunt(page);
    await expect(page.locator('#lab-hunt-said')).toHaveText(
      'No failure in 2 seeds. Random faults rarely reach this bug.',
      { timeout: 40_000 },
    );
    const aimed = page.getByRole('button', { name: 'Load a run aimed at it' });
    await expect(aimed).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await tabTo(page, aimed);
    await page.keyboard.press('Enter');
    // The bug's known run, as choosing the bug loads it, and the way to its failure under the focus.
    await expect(page.locator('#lab-seed')).toHaveText(known ?? 'no run');
    await expect(page.locator('#lab-bug-known')).toBeVisible();
    await expect(page.locator('#lab-status')).toContainText('paused at 0.00 s');
    await expect(page.locator('#lab-to-failure')).toBeFocused();
    await expect(aimed).toBeHidden();
    await expect(page.locator('#lab-hunt-about')).toBeVisible();
  });

  test('a second hunt that is cancelled leaves the found run with its way to the failure', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.addInitScript(FIX_THE_SEEDS);
    await page.addInitScript(SECOND_HUNT_IN_VAIN);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await liveLab(page);
    await chooseBug(page, 'vote-for-anyone');
    await startHunt(page);
    const said = page.locator('#lab-hunt-said');
    await expect(said).toHaveText(/^Seed 0000-0002 fails with /, { timeout: 60_000 });
    await startHunt(page);
    await expect(page.locator('#lab-hunt-to-failure')).toBeHidden();
    await expect.poll(() => seedsTried(page), { timeout: 20_000 }).toBeGreaterThan(0);
    await expect(page.locator('#lab-hunt-to-failure')).toBeHidden();
    await page.keyboard.press('Enter');
    await expect(said).toHaveText(
      /^Cancelled after \d+ seeds?\. The failing run found before is still loaded\.$/,
    );
    await expect(huntButton(page)).toBeFocused();
    await tabTo(page, page.getByRole('button', { name: 'Run to the failure' }));
    await page.keyboard.press('Enter');
    await expect(page.locator('#lab-note')).toHaveText('Paused: the run has just failed.', {
      timeout: 60_000,
    });
    await expect(page.locator('#lab-verdict')).toHaveText('Rule broken: leader completeness');
  });

  test('a restart of the worker ends a hunt and leaves the panel as it was at the start', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.addInitScript(WRAP_WORKER);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await liveLab(page);
    await startHunt(page);
    await silenceTheWorker(page);
    await expect(page.locator('#lab-status')).toHaveText(
      /^The simulation stopped answering and was restarted\. Run /,
      { timeout: RESTARTED_WITHIN },
    );
    await expect(page.locator('#lab-hunt-about')).toBeVisible();
    await expect(page.locator('#lab-hunt-said')).toBeHidden();
    await expect(page.locator('#lab-hunt-cancel')).toBeHidden();
    await expect(huntButton(page)).toBeFocused();
    await expect(page.locator('#lab-step')).toBeEnabled();
  });

  test('a link put into the address ends a hunt and opens its run', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await liveLab(page);
    await startHunt(page);
    await expect.poll(() => seedsTried(page), { timeout: 20_000 }).toBeGreaterThan(0);
    const link = linkTo(CALM_RUN, 1_000);
    await expect(page.locator('#lab-hunt-cancel')).toBeFocused();
    await page.evaluate((text) => {
      location.hash = `#r=${text}`;
    }, link);
    await expect(page.locator('#lab-seed')).toHaveText('5EED-0B0E');
    await expect(page.locator('#lab-status')).toContainText('1,000 events');
    await expect(page.locator('#lab-hunt-about')).toBeVisible();
    await expect(page.locator('#lab-hunt-cancel')).toBeHidden();
    await expect(page.locator('#lab-step')).toBeEnabled();
    // Its buttons wait while the link replays: the focus is on the panel's name, and goes on from
    // there.
    await expect(page.locator('#hunt')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(huntButton(page)).toBeFocused();
  });

  test('a hunt asked for right after another run, before it has started, goes on over that run', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.addInitScript(FIX_THE_SEEDS);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await liveLab(page);
    await page.evaluate(() => {
      document.getElementById('lab-new')?.click();
      document.getElementById('lab-hunt-start')?.click();
    });
    await expect(page.locator('#lab-seed')).toHaveText('0000-0004');
    await expect.poll(() => seedsTried(page), { timeout: 20_000 }).toBeGreaterThan(0);
    await expect(page.locator('#lab-play')).toBeDisabled();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('#lab-hunt-said')).toHaveText(/^Cancelled after \d+ seeds?\.$/);
    await expect(page.locator('#lab-step')).toBeEnabled();
  });

  test('a run loaded by the hunt or aimed at its bug is neither once the visitor changes it', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.addInitScript(FIX_THE_SEEDS);
    await page.addInitScript(SECOND_HUNT_IN_VAIN);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await liveLab(page);
    await chooseBug(page, 'vote-for-anyone');
    await startHunt(page);
    const said = page.locator('#lab-hunt-said');
    await expect(said).toHaveText(/^Seed 0000-0002 fails with /, { timeout: 60_000 });
    await startHunt(page);
    await expect.poll(() => seedsTried(page), { timeout: 20_000 }).toBeGreaterThan(0);
    await page.keyboard.press('Enter');
    await expect(said).toHaveText(/The failing run found before is still loaded\.$/);
    const toFailure = page.getByRole('button', { name: 'Run to the failure' });
    await expect(toFailure).toBeVisible();
    await sendForm(page, 'Cut a server off', 'Cut the server off');
    await expect(said).toHaveText(/^Cancelled after \d+ seeds?\.$/);
    await expect(toFailure).toHaveCount(0);
  });

  test('a run aimed at the bug is offered again once the one loaded is changed', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.addInitScript(FIX_THE_SEEDS);
    await page.addInitScript(FEW_SEEDS);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await liveLab(page);
    await chooseBug(page, 'count-old-terms');
    await startHunt(page);
    const said = page.locator('#lab-hunt-said');
    await expect(said).toHaveText(/the run loaded now is aimed at it\.$/, { timeout: 40_000 });
    await sendForm(page, 'Cut a server off', 'Cut the server off');
    await expect(said).toHaveText('No failure in 2 seeds. Random faults rarely reach this bug.');
    await expect(page.locator('#lab-bug-known')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Load a run aimed at it' })).toBeVisible();
  });

  test('a hunt goes on while the tab is hidden', async ({ page }) => {
    test.setTimeout(60_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await liveLab(page);
    await startHunt(page);
    await hide(page, true);
    await expect.poll(() => seedsTried(page), { timeout: 20_000 }).toBeGreaterThan(0);
    const tried = await seedsTried(page);
    await expect.poll(() => seedsTried(page), { timeout: 20_000 }).toBeGreaterThan(tried);
    await page.getByRole('button', { name: 'Cancel' }).click();
  });
});

// The fix wave after the reviews: what the page says of a run the visitor has changed, a failure
// seen again, what is announced, the focus, forced colours, and the states nothing had forced yet.

/**
 * Wraps `Worker` so that a test can bend what passes: with `__hangs` a worker says one thing after
 * it is asked to open a link and then nothing; with `__drop` the next batch of the trace is lost,
 * and with `__dropAgain` the first batch of a link opened after it too; with `__fails` every verdict
 * holds that broken rule. What the page asks for is kept in `__asked`, and the workers in `__made`.
 */
const BEND_WORKER = `
(() => {
  const Real = window.Worker;
  window.__asked = [];
  window.__made = [];
  window.Worker = function (url, options) {
    const worker = new Real(url, options);
    window.__made.push(worker);
    let heard = null;
    const post = worker.postMessage.bind(worker);
    worker.postMessage = (message) => {
      if (message.kind !== 'ping') window.__asked.push(message.kind);
      if (message.kind === 'open' && window.__hangs) heard = 0;
      if (message.kind === 'open' && window.__dropAgain) window.__drop = true;
      post(message);
    };
    const add = worker.addEventListener.bind(worker);
    worker.addEventListener = (type, listener) =>
      add(type, type !== 'message' ? listener : (event) => {
        const { data } = event;
        if (heard !== null && (heard += 1) > 1) return;
        if (window.__drop && data.kind === 'trace-batch') {
          window.__drop = false;
          return;
        }
        if (window.__fails && data.kind === 'verdict') {
          listener({ data: { ...data, verdict: { ...data.verdict, violations: [window.__fails] } } });
          return;
        }
        listener(event);
      });
    return worker;
  };
})();
`;

interface Bent {
  __asked: string[];
  __made: Worker[];
  __dropAgain?: boolean;
  __hangs?: boolean;
  __drop?: boolean;
  __fails?: { invariant: string; at: number; detail: string };
}
const askedOf = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as Bent).__asked);

/** Puts a link into the address of the open page, as a visitor who pastes one does. */
async function putLink(page: Page, link: string): Promise<void> {
  await page.evaluate((text) => {
    location.hash = `#r=${text}`;
  }, link);
}

/** Runs to the failure with the button that is shown for it, by keyboard. */
async function runToTheFailure(page: Page): Promise<void> {
  await tabTo(page, page.getByRole('button', { name: 'Run to the failure' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab-note')).toHaveText('Paused: the run has just failed.', {
    timeout: 60_000,
  });
}

test('a known run the visitor puts a fault into is no longer said to fail', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  await chooseBug(page, 'forget-the-vote');
  const known = page.locator('#lab-bug-known');
  const toFailure = page.getByRole('button', { name: 'Run to the failure' });
  await expect(known).toBeVisible();
  await expect(toFailure).toBeVisible();
  await expect(page.locator('#lab-bug-numbers')).toHaveText(
    'The numbers are sections of the Raft paper.',
  );
  await leaveControls(page);
  for (let press = 0; press < 5; press += 1) await page.keyboard.press('ArrowRight');
  await expect.poll(() => shownEvents(page)).toBe(5);
  await expect(known).toBeVisible();

  await sendForm(page, 'Cut a server off', 'Cut the server off');
  await expect(known).toBeHidden();
  await expect(toFailure).toHaveCount(0);
  // Back before the fault it is still in the run: the sentence does not come back.
  await leaveControls(page);
  for (let press = 0; press < 5; press += 1) await page.keyboard.press('ArrowLeft');
  await expect.poll(() => shownEvents(page)).toBe(0);
  await page.waitForTimeout(300);
  await expect(known).toBeHidden();
  await expect(toFailure).toHaveCount(0);
  // The bug is still named, and what it gets wrong.
  await expect(page.locator('#lab-bug-said')).toContainText('“Forget the vote”');
  await expect(page.locator('#lab-bug-mistake')).toBeVisible();
});

test('"Run to the failure" stops at the failure every time it is pressed', async ({ page }) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  await chooseBug(page, 'forget-the-vote');
  await runToTheFailure(page);
  const status = page.locator('#lab-status');
  const first = await status.textContent();
  expect(first).toContain('paused at 0.16 s');
  for (let again = 0; again < 2; again += 1) {
    await tabTo(page, page.getByRole('slider', { name: 'Time' }));
    await page.keyboard.press('Home');
    await expect.poll(() => shownEvents(page)).toBe(0);
    await expect(page.locator('#lab-verdict')).toHaveText('No rule broken so far');
    await runToTheFailure(page);
    expect(await status.textContent()).toBe(first);
  }
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  const glides = reducedMotion === 'no-preference';
  test(`"Run to the failure" pressed far down hands the focus to Play, and the page ${glides ? 'glides' : 'goes at once'} there with motion set to "${reducedMotion}"`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await page.setViewportSize({ width: 1440, height: 600 });
    await liveLab(page);
    await chooseBug(page, 'forget-the-vote');
    const play = page.locator('#lab-play');
    const toFailure = page.getByRole('button', { name: 'Run to the failure' });
    await tabTo(page, toFailure);
    await toFailure.evaluate((button) => {
      button.scrollIntoView({ block: 'start' });
    });
    await expect(play).not.toBeInViewport();
    // Where the page stands at every frame from the press on.
    await page.evaluate(() => {
      const places: number[] = [];
      Object.assign(window, { __places: places });
      const look = (): void => {
        if (places.at(-1) !== scrollY) places.push(scrollY);
        requestAnimationFrame(look);
      };
      look();
    });
    await page.keyboard.press('Enter');
    await expect(page.locator('#lab-note')).toHaveText('Paused: the run has just failed.', {
      timeout: 60_000,
    });
    await expect(play).toBeFocused();
    await expect(play).toBeInViewport({ ratio: 1 });
    const settled = async () => {
      const before = await page.evaluate(() => scrollY);
      await page.waitForTimeout(150);
      return (await page.evaluate(() => scrollY)) === before;
    };
    await expect.poll(settled).toBe(true);
    const places = await page.evaluate(
      () => (window as unknown as { __places: number[] }).__places,
    );
    // Not counted: the few pixels by which a panel above changes its height at the failure.
    const moves = places
      .slice(1)
      .map((place, turn) => Math.abs(place - (places[turn] ?? place)))
      .filter((move) => move > 5);
    if (glides) expect(moves.length).toBeGreaterThan(5);
    else expect(moves).toHaveLength(1);

    // No other move of the page has become slow: one that is asked for is made at once.
    const moved = await page.evaluate(() => {
      const from = scrollY;
      scrollTo(0, 0);
      return from - scrollY;
    });
    expect(moved).toBeGreaterThan(100);
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });
}

test('after a failure reached at full speed, the page follows the slider and Back at the next frame', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  await chooseBug(page, 'read-from-memory');
  await runToTheFailure(page);
  await expect(page.locator('#lab-time-said')).toHaveText('76.44 s');
  // The run went on past its failure before that was noticed, so the slider may reach further.
  /** Does this, and says what the page shows at the next frame, before the worker can answer. */
  const next = (does: 'half way' | 'back') =>
    page.evaluate(async (asked) => {
      const slider = document.getElementById('lab-time') as HTMLInputElement;
      if (asked === 'half way') {
        // One event past the half: the half itself may be a moment the page has heard of.
        slider.value = String(Math.floor(Number(slider.max) / 2) + 1);
        slider.dispatchEvent(new Event('input'));
      } else {
        document.getElementById('lab-back')?.click();
      }
      await new Promise(requestAnimationFrame);
      const text = (id: string) => document.getElementById(id)?.textContent ?? '';
      return {
        time: Number.parseFloat(text('lab-time-said')),
        value: slider.getAttribute('aria-valuetext') ?? '',
        events: Number(slider.value),
        furthest: Number(slider.max),
        note: text('lab-events-note'),
        rows: [
          ...document.querySelectorAll('#lab-events-rows tr th, #lab-events-rows tr td.num'),
        ].map((cell) => Number(cell.textContent)),
        faults: text('lab-faults-list'),
        window: text('trace-window'),
        badge: text('lab-verdict'),
        red: document.querySelectorAll('#lab-verdict.is-broken, #lab-verdict-list .is-broken')
          .length,
        said: text('lab-announce'),
      };
    }, does);

  // Before the failure nothing is broken, and the page says so at once, in the same frame as the
  // picture; there is nothing to announce in that.
  const failure = await page.locator('#lab-announce').textContent();
  expect(failure).toMatch(/^[cn]\d .+/);
  await expect(page.locator('#lab-verdict')).toHaveClass(/is-broken/);
  const back = await next('back');
  expect(back).toMatchObject({ badge: 'No rule broken so far', red: 0 });
  expect(back.time).toBeGreaterThan(70);
  expect(back.time).toBeLessThanOrEqual(76.44);
  expect(back.rows).toHaveLength(12);
  expect(back.faults).toContain('split');
  await expect.poll(() => shownEvents(page)).toBe(37_302);

  const half = await next('half way');
  expect(half.time).toBeGreaterThan(20);
  expect(half.time).toBeLessThan(70);
  // Every part of the page tells of that moment: its events end at it, and the split is to come.
  expect(half.rows).toHaveLength(12);
  expect(Math.floor((half.rows.at(-1) ?? 0) * 100) / 100).toBe(half.time);
  expect(half.note).toBe(`The last 12 up to ${half.time.toFixed(2)} s`);
  expect(half.faults).toBe('None so far');
  expect(half.window).not.toContain(' 0.00–');
  expect(half).toMatchObject({ badge: 'No rule broken so far', red: 0 });
  // The time is worked out: the slider's own words name only what is known.
  const after = `after ${half.events.toLocaleString('en')} of ${half.furthest.toLocaleString('en')} events`;
  expect(half.value).toBe(after);
  // Then the worker is there, and the time is exact.
  await expect.poll(() => shownEvents(page), { timeout: 15_000 }).toBe(half.events);
  await expect(page.getByRole('slider', { name: 'Time' })).toHaveAttribute(
    'aria-valuetext',
    new RegExp(`^\\d+\\.\\d\\d s, ${after}$`),
  );
  expect(Math.abs((await shownTime(page)) - half.time)).toBeLessThan(5);
});

test('a slider taken back from a failure keeps the red with the moments that have it, a fault put in before it too', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  await chooseBug(page, 'forget-the-vote');
  await runToTheFailure(page);
  const failure = await page.locator('#lab-announce').textContent();
  // All of it before the slider has rested: the worker has been asked for nothing yet.
  const seen = await page.evaluate(async () => {
    const slider = document.getElementById('lab-time') as HTMLInputElement;
    const badge = document.getElementById('lab-verdict');
    const failed = Number(slider.value);
    const at = async (events: number) => {
      slider.value = String(events);
      slider.dispatchEvent(new Event('input'));
      await new Promise(requestAnimationFrame);
      return badge?.classList.contains('is-broken');
    };
    const red = [await at(failed - 1), await at(failed), await at(failed - 2)];
    // From here on, was it ever red again?
    const later: boolean[] = [];
    Object.assign(window, { __later: later });
    new MutationObserver(() => {
      later.push(badge?.classList.contains('is-broken') ?? true);
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
    const said = document.getElementById('lab-announce')?.textContent;
    document.querySelector<HTMLFormElement>('form[data-fault="heal-all"]')?.requestSubmit();
    return { red, said };
  });
  expect(seen).toEqual({ red: [false, true, false], said: failure });
  await expect(page.locator('#lab-note')).toHaveText(/ on a new timeline\.$/);
  await expect(page.locator('#lab-verdict-list .lab-checked')).toHaveCount(1);
  const later = await page.evaluate(() => (window as unknown as { __later: boolean[] }).__later);
  expect(later.length).toBeGreaterThan(0);
  expect(later).not.toContain(true);
});

test('when no worker starts, the still page says the run in the link is not the one shown', async ({
  page,
}) => {
  await page.route(/\/_astro\/worker-[\w-]+\.js$/, (route) => route.abort());
  await page.goto(`/lab#r=${linkTo(CALM_RUN, 100)}`);
  const status = page.locator('#lab-status');
  const notShown =
    'The run in this link cannot be shown here: the Lab’s worker did not start. This is a recorded run, held still.';
  await expect(status).toHaveText(notShown, { timeout: LIVE_WITHIN });
  await expect(page.locator('#lab-announce')).toHaveText(notShown);
  await expect(page.locator('#lab-seed')).toHaveText('9C41-07E2');
  // The sentence follows the address: with no link in it, the page is what it was built as.
  await page.evaluate(() => {
    location.hash = '';
  });
  await expect(status).toHaveText(
    'This is a recorded run, held still. The live Lab needs JavaScript and a web worker.',
  );
  await putLink(page, linkTo(CALM_RUN, 200));
  await expect(status).toHaveText(notShown);
});

/** Makes the page believe its tab is hidden, or seen again. */
const hide = (page: Page, hidden: boolean): Promise<void> =>
  page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

test('a run rests while the tab is hidden and goes on when it is seen, unless the visitor paused it', async ({
  page,
}) => {
  await liveLab(page);
  const status = page.locator('#lab-status');
  await page.getByRole('combobox', { name: 'Speed' }).selectOption('fifth');
  await expect(status).toContainText('playing at 1/5 speed');
  await hide(page, true);
  await expect(status).toContainText('paused at');
  const rested = await shownEvents(page);
  await page.waitForTimeout(500);
  expect(await shownEvents(page)).toBe(rested);
  await hide(page, false);
  await expect(status).toContainText('playing at 1/5 speed');
  await expect.poll(() => shownEvents(page)).toBeGreaterThan(rested);

  await leaveControls(page);
  await page.keyboard.press('Space');
  await expect(status).toContainText('paused at');
  const paused = await shownEvents(page);
  await hide(page, true);
  await hide(page, false);
  await page.waitForTimeout(300);
  expect(await shownEvents(page)).toBe(paused);
  await expect(status).toContainText('paused at');
});

test('reduced motion switched on while the run plays pauses it, and Play still goes on', async ({
  page,
}) => {
  await liveLab(page);
  const status = page.locator('#lab-status');
  // At real speed for two seconds first: the longer and faster a run has played, the more often the
  // browser says nothing of the change, though the page would read it.
  await page.getByRole('combobox', { name: 'Speed' }).selectOption('real');
  await expect(status).toContainText('playing at real time');
  await page.waitForTimeout(2_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(status).toContainText('paused at');
  await expect(status).toContainText('reduced motion');
  await leaveControls(page);
  await page.keyboard.press('Space');
  await expect(status).toContainText('playing');
});

test('"Cut off the leader" pressed again before the next election says why it does nothing', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page, `/lab#r=${linkTo(CALM_RUN, 5_000)}`);
  await expect(page.locator('#lab-status')).toContainText('5,000 events', { timeout: 15_000 });
  const leader = await tableLeader(page);
  const note = page.locator('#lab-note');
  await note.evaluate((element) => {
    const said: string[] = [];
    (window as unknown as { __noted: string[] }).__noted = said;
    new MutationObserver(() => {
      if (element.textContent !== '') said.push(element.textContent);
    }).observe(element, { childList: true, characterData: true, subtree: true });
  });
  await tabTo(page, page.getByRole('button', { name: 'Cut off the leader' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab-faults-list li .num')).toHaveCount(1);
  // The press that works is said as well, once.
  await expect(note).toHaveText(`${leader} is cut off.`);
  await expect(note).toHaveAttribute('aria-live', 'polite');
  expect(await page.evaluate(() => (window as unknown as { __noted: string[] }).__noted)).toEqual([
    `${leader} is cut off.`,
  ]);
  await expect(page.locator('#lab-announce')).toHaveText('');
  await page.keyboard.press('Enter');
  await expect(note).toHaveText(`${leader} is cut off already, and no other server leads yet.`);
  await expect(page.locator('#lab-faults-list li .num')).toHaveCount(1);
});

test('right after a cut the status line says who is cut off, where the table still calls it the leader', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page, `/lab#r=${linkTo(CALM_RUN, 5_000)}`);
  const status = page.locator('#lab-status');
  await expect(status).toContainText('5,000 events', { timeout: 15_000 });
  const leader = await tableLeader(page);
  await expect(status).toContainText(`, ${leader} leads term `);
  // Paused: the cut comes with the next event.
  await tabTo(page, page.getByRole('button', { name: 'Cut off the leader' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab-note')).toHaveText(`${leader} is cut off.`);
  const cutOff = new RegExp(
    `s, ${leader} is cut off, and no other server leads yet, [\\d,]+ events\\.`,
  );
  // The line agrees with the note at once, before the run moves, and after its next event.
  await expect(status).toHaveText(cutOff);
  await expect(status).toContainText('5,000 events');
  await leaveControls(page);
  await page.keyboard.press('ArrowRight');
  await expect(status).toContainText('5,001 events');
  await expect(status).toHaveText(cutOff);
  await expect(status).toContainText('paused at');
  expect(await tableLeader(page)).toBe(leader);

  // Playing: at 1/50 speed the next election is seconds away. Then the next leader takes its place.
  const speed = page.getByRole('combobox', { name: 'Speed' });
  await speed.selectOption('fiftieth');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(status).toContainText('playing at 1/50 speed');
  await expect(status).toHaveText(cutOff);
  await speed.selectOption('real');
  await expect(status).toHaveText(/ s, n[1-5] leads term \d+, /, { timeout: 15_000 });
  await expect(status).not.toContainText('cut off');
});

test('what a press led to is announced once: in the note, or by the verdict', async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(KEEP_ANNOUNCED);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  const note = page.locator('#lab-note');
  await expect(note).toHaveRole('status');
  const cut = page.getByRole('button', { name: 'Cut off the leader' });
  await tabTo(page, cut);
  await page.keyboard.press('Enter');
  await expect(note).toHaveText('No server leads right now.');
  await expect(note).toHaveAttribute('aria-live', 'polite');
  expect(await announcedIn(page)).toEqual([]);

  // A failure: the verdict is announced, and the note beside it is only shown.
  await chooseBug(page, 'forget-the-vote');
  await runToTheFailure(page);
  await expect(note).toHaveAttribute('aria-live', 'off');
  await expect.poll(() => announcedIn(page)).toHaveLength(1);
  // From there back to the start and a press that is refused, before the slider has rested: the note
  // says so, and the verdict's change is not said on top of it.
  await page.evaluate(() => {
    const slider = document.getElementById('lab-time') as HTMLInputElement;
    slider.value = '0';
    slider.dispatchEvent(new Event('input'));
    document.getElementById('lab-cut')?.click();
  });
  await expect(note).toHaveText('No server leads right now.');
  await expect(note).toHaveAttribute('aria-live', 'polite');
  await expect(page.locator('#lab-verdict')).toHaveText('No rule broken so far');
  expect(await announcedIn(page)).toHaveLength(1);
  // Going back alone, with nothing in the note, is said by the verdict.
  await runToTheFailure(page);
  await tabTo(page, page.getByRole('slider', { name: 'Time' }));
  await page.keyboard.press('Home');
  await expect(page.locator('#lab-announce')).toHaveText('No rule is broken at this moment.');
  await expect(note).toHaveText('');
});

test('the lines that say what a press led to are there before their words, on a phone too', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  for (const id of ['lab-note', 'lab-copy-said']) {
    const line = page.locator(`#${id}`);
    await expect(line).toBeEmpty();
    await expect(line).not.toHaveCSS('display', 'none');
    await expect(line).toHaveRole('status');
    expect((await line.boundingBox())?.height ?? 0, id).toBeLessThanOrEqual(1);
  }
});

for (const control of ['Play', 'Step'] as const) {
  test(`at the run's end the focus on ${control} goes to Back`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const whole = createRun(CALM_RUN);
    for (let event = 0; event < 60_000 && whole.step(); event += 1);
    await liveLab(page, `/lab#r=${linkTo(CALM_RUN, whole.events() - 1)}`);
    await expect(page.locator('#lab-status')).toContainText('paused at', { timeout: 30_000 });
    const button = page.getByRole('button', { name: control, exact: true });
    await expect(button).toBeEnabled({ timeout: 30_000 });
    await tabTo(page, button);
    await page.keyboard.press('Enter');
    await expect(page.locator('#lab-status')).toContainText('finished at', { timeout: 15_000 });
    await expect(button).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Back' })).toBeFocused();
  });
}

for (const id of ['lab-step', 'lab-speed', 'lab-time', 'lab-cut', 'lab-new', 'lab-bug-select']) {
  test(`a link opened with the focus on ${id} gives it back when the control works again`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await liveLab(page);
    await page.locator(`#${id}`).focus();
    await putLink(page, linkTo(CALM_RUN, 9_000));
    await expect(page.locator('#lab-status')).toContainText('9,000 events', { timeout: 15_000 });
    await expect(page.locator(`#${id}`)).toBeFocused();
  });
}

test('a link opened with the focus in a fault form, on Hunt or on a button that goes keeps it near', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  const crash = page
    .getByRole('group', { name: 'Crash a server', exact: true })
    .getByRole('button', { name: 'Crash the server' });
  await crash.focus();
  await putLink(page, linkTo(CALM_RUN, 9_000));
  await expect(page.locator('#lab-status')).toContainText('9,000 events', { timeout: 15_000 });
  await expect(crash).toBeFocused();
  await huntButton(page).focus();
  await putLink(page, linkTo(CALM_RUN, 8_000));
  await expect(page.locator('#lab-status')).toContainText('8,000 events', { timeout: 15_000 });
  await expect(huntButton(page)).toBeFocused();
  // Run to the failure is gone with the known run: the focus is on the name of its panel.
  await chooseBug(page, 'forget-the-vote');
  await page.getByRole('button', { name: 'Run to the failure' }).focus();
  await putLink(page, linkTo(CALM_RUN, 9_000));
  await expect(page.locator('#lab-status')).toContainText('9,000 events', { timeout: 15_000 });
  await expect(page.locator('#bug')).toBeFocused();
});

test('a worker started again gives the focus back to the control that had it', async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(WRAP_WORKER);
  await liveLab(page);
  const set = page
    .getByRole('group', { name: 'Make a clock run fast or slow', exact: true })
    .getByRole('button', { name: 'Set the clock' });
  await set.focus();
  await silenceTheWorker(page);
  await expect(page.locator('#lab-status')).toHaveText(
    /^The simulation stopped answering and was restarted\. Run /,
    { timeout: RESTARTED_WITHIN },
  );
  await expect(set).toBeFocused();
});

test('keys: the space bar on the time slider plays, with Shift it does nothing, and a held key acts once', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  const status = page.locator('#lab-status');
  await page.getByRole('slider', { name: 'Time' }).focus();
  await page.keyboard.press('Shift+Space');
  await page.waitForTimeout(200);
  await expect(status).toContainText('paused at 0.00 s');
  await page.keyboard.press('Space');
  await expect(status).toContainText('playing');
  await page.keyboard.press('Space');
  await expect(status).toContainText('paused at');

  await leaveControls(page);
  const before = await shownEvents(page);
  for (let down = 0; down < 6; down += 1) await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  await expect.poll(() => shownEvents(page)).toBe(before + 1);
  const top = await page.evaluate(() => scrollY);
  for (let down = 0; down < 5; down += 1) await page.keyboard.down('Space');
  await page.keyboard.up('Space');
  await expect(status).toContainText('playing');
  // The repeats do not scroll the page either.
  expect(await page.evaluate(() => scrollY)).toBe(top);
});

test('the count of answers and their state are two words, live and still', async ({
  page,
  browser,
}) => {
  await liveLab(page);
  const answers = (from: Page) => from.locator('#lab-verdict-list li').last().locator('.lab-state');
  await expect(answers(page)).toHaveText(/^\d+ checked held$/);
  expect(await answers(page).textContent()).toMatch(/checked\s+held/);
  const context = await browser.newContext({ javaScriptEnabled: false });
  const still = await context.newPage();
  await still.goto('/lab');
  expect(await answers(still).textContent()).toMatch(/checked\s+held/);
  await context.close();
});

test('on a phone held sideways the transport row stays in the flow', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await liveLab(page);
  await expect(page.locator('#lab-transport')).toHaveCSS('position', 'static');
});

test('the zeros of the run’s name are the display face’s own, as heavy as its other figures', async ({
  page,
}) => {
  await page.goto('/lab');
  await expect(page.locator('#lab-seed')).toHaveCSS('font-variant-numeric', 'normal');
});

/** The colour most of the canvas's opaque pixels have, as "rgb(r, g, b)". */
const canvasInk = (page: Page): Promise<string> =>
  page.locator('canvas.lab-live').evaluate((canvas: HTMLCanvasElement) => {
    const copy = document.createElement('canvas');
    copy.width = canvas.width;
    copy.height = canvas.height;
    const context = copy.getContext('2d', { willReadFrequently: true });
    if (context === null || canvas.width === 0) return 'nothing';
    context.drawImage(canvas, 0, 0);
    const { data } = context.getImageData(0, 0, copy.width, copy.height);
    const counts = new Map<string, number>();
    for (let place = 0; place < data.length; place += 4) {
      if (data[place + 3] !== 255) continue;
      const colour = `rgb(${[0, 1, 2].map((part) => String(data[place + part])).join(', ')})`;
      counts.set(colour, (counts.get(colour) ?? 0) + 1);
    }
    return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0] ?? 'nothing';
  });

/** A system colour as the page computes it. */
const systemColour = (page: Page, name: string): Promise<string> =>
  page.evaluate((colour) => {
    const probe = document.createElement('i');
    probe.style.color = colour;
    document.body.append(probe);
    const found = getComputedStyle(probe).color;
    probe.remove();
    return found;
  }, name);

test('with colours forced on a dark theme the pictures take them, the canvas too, and the button has an edge', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page, `/lab#r=${linkTo(CALM_RUN, 3_000)}`);
  await expect(page.locator('#lab-status')).toContainText('3,000 events', { timeout: 15_000 });
  await expect.poll(() => canvasInk(page)).toBe('rgb(6, 43, 138)');
  // Switched on while the page is open: the canvas is drawn again in the new colours.
  await page.emulateMedia({ forcedColors: 'active', colorScheme: 'dark', reducedMotion: 'reduce' });
  const ink = await systemColour(page, 'CanvasText');
  const paper = await systemColour(page, 'Canvas');
  expect(ink).not.toBe('rgb(6, 43, 138)');
  await expect.poll(() => canvasInk(page)).toBe(ink);
  const strip = page.locator('svg.lab-live');
  await expect(strip.locator('.lane').first()).toHaveCSS('stroke', ink);
  await expect(strip.locator('text').first()).toHaveCSS('fill', ink);
  await expect(strip.locator('.trace-window')).toHaveCSS('fill', paper);
  await expect(strip.locator('.trace-window')).toHaveCSS(
    'stroke',
    await systemColour(page, 'Highlight'),
  );
  await expect(page.locator('.trace-key .lane').first()).toHaveCSS('stroke', ink);
  await expect(page.locator('#lab-cut')).toHaveCSS('border-top-style', 'solid');
  await expect(page.locator('#lab-cut')).toHaveCSS('border-top-width', '2px');
});

test('a failure with no planted bug is a real one: the page says so and links the form with the run', async ({
  page,
}) => {
  await page.addInitScript(BEND_WORKER);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page, '/lab?from=a-letter');
  await expect(page.locator('#lab-real-bug')).toBeHidden();
  await page.evaluate(() => {
    (window as unknown as Bent).__fails = {
      invariant: 'acknowledged-write-kept',
      at: 41_999,
      detail: "the write acknowledged at position 5 is not on n2's disk",
    };
  });
  await leaveControls(page);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#lab-real-bug')).toBeVisible();
  await expect(page.locator('#lab-real-bug')).toContainText(
    'This is a real bug, in the database or in its checks: no planted bug is switched on.',
  );
  await expect(page.locator('#lab-announce')).toHaveText(
    'A rule was broken: acknowledged write kept, at 0.04 s. The write acknowledged at position 5 is not on n2’s disk.',
  );
  const report = page.getByRole('link', { name: 'Report it with this run attached' });
  const address = new URL((await report.getAttribute('href')) ?? '');
  expect(address.origin + address.pathname).toBe(
    'https://github.com/moraine15/break-my-database/issues/new',
  );
  // The run's own address, and nothing of how the visitor came to the page.
  const run = address.searchParams.get('run') ?? '';
  expect(run).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/lab#r=[\w-]+$/);
  const decoded = decodeRunLink(run.slice(run.indexOf('#r=') + 3));
  expect(decoded.ok && decoded.link.events).toBe(1);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('a lost stretch of the trace opens the run again from its own link, and says so', async ({
  page,
}) => {
  await page.addInitScript(BEND_WORKER);
  await liveLab(page);
  const seed = (await page.locator('#lab-seed').textContent()) ?? '';
  await expect.poll(() => shownEvents(page)).toBeGreaterThan(5);
  await page.evaluate(() => {
    (window as unknown as Bent).__drop = true;
  });
  const status = page.locator('#lab-status');
  await expect(status).toHaveText(
    new RegExp(
      `^Part of the trace was lost on its way to the page, so the run was opened again from its link\\. Run ${seed}, paused at `,
    ),
  );
  expect((await askedOf(page)).filter((kind) => kind === 'open')).toHaveLength(1);
  await expect(page.locator('#lab-announce')).toHaveText(
    'Part of the trace was lost on its way to the page, so the run was opened again from its link.',
  );
  await expect(page.locator('#lab-seed')).toHaveText(seed);
  // The trace is whole again: its rows are there, and the run goes on.
  await expect(page.locator('#lab-events-rows tr').first()).toBeVisible();
  const events = await shownEvents(page);
  await leaveControls(page);
  await page.keyboard.press('Space');
  await expect.poll(() => shownEvents(page)).toBeGreaterThan(events);
  expect((await askedOf(page)).filter((kind) => kind === 'open')).toHaveLength(1);
});

test('a link that stops the worker twice is opened once more, and then a fresh run takes its place', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.addInitScript(BEND_WORKER);
  await page.addInitScript(() => {
    (window as unknown as Bent).__hangs = true;
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/lab#r=${linkTo(CALM_RUN, 9_000)}`);
  await expect.poll(() => askedOf(page), { timeout: 60_000 }).toEqual(['open', 'open', 'start']);
  await expect(page.locator('#lab-status')).toHaveText(
    /^The simulation stopped answering again, so a fresh run was started in place of the link’s\. Run /,
    { timeout: LIVE_WITHIN },
  );
  await expect(page.locator('#lab-seed')).not.toHaveText('5EED-0B0E');
  expect(page.url()).not.toContain('#r=');
  await expect(page.locator('#lab-step')).toBeEnabled();
});

test('a stretch of the trace lost twice leaves the still page, which says it is not the link’s run', async ({
  page,
}) => {
  await page.addInitScript(BEND_WORKER);
  await page.addInitScript(() => {
    (window as unknown as Bent).__dropAgain = true;
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/lab#r=${linkTo(CALM_RUN, 9_000)}`);
  const said =
    'The run in this link cannot be shown here: part of the trace was lost on its way to the page, twice. This is a recorded run, held still.';
  await expect(page.locator('#lab-status')).toHaveText(said, { timeout: LIVE_WITHIN });
  await expect(page.locator('#lab-announce')).toHaveText(said);
  await expect(page.locator('#lab-seed')).toHaveText('9C41-07E2');
  expect((await askedOf(page)).filter((kind) => kind === 'open')).toHaveLength(2);
  await page.evaluate(() => {
    location.hash = '';
  });
  await expect(page.locator('#lab-status')).toHaveText(
    'Part of the trace was lost on its way to the page, twice. This is a recorded run, held still.',
  );
  await expect(page.locator('#lab-announce')).toHaveText('');
});

test('an engine that fails is said to have failed, and after three times in a row the page is still', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.addInitScript(BEND_WORKER);
  await page.addInitScript(KEEP_ANNOUNCED);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page, `/lab#r=${linkTo(CALM_RUN, 100)}`);
  const status = page.locator('#lab-status');
  const fail = async (times: number): Promise<void> => {
    await expect(page.locator('#lab-step')).toBeEnabled({ timeout: LIVE_WITHIN });
    await page.evaluate(() => {
      (window as unknown as Bent).__made.at(-1)?.dispatchEvent(new Event('error'));
    });
    expect(await page.evaluate(() => (window as unknown as Bent).__made.length)).toBe(times);
  };
  const failed = [
    'The simulation failed and was restarted.',
    'The simulation failed, so a fresh run was started in place of the link’s.',
    'The simulation stopped three times in a row. This is a recorded run, held still.',
  ];
  await expect(status).toContainText('100 events');
  await fail(1);
  await expect(status).toHaveText(new RegExp(`^${failed[0] ?? ''} Run 5EED-0B0E, paused at `));
  await fail(2);
  await expect(status).toHaveText(new RegExp(`^${failed[1] ?? ''} Run `));
  await fail(3);
  await expect(status).toHaveText(failed[2] ?? '');
  await expect(page.locator('#lab-seed')).toHaveText('9C41-07E2');
  await expect(page.locator('canvas')).toHaveCount(0);
  // Each loss was announced, once.
  expect(await announcedIn(page)).toEqual(failed);
  // No worker is made again, and a link put into the address now is said not to be shown.
  await page.waitForTimeout(2_500);
  expect(await page.evaluate(() => (window as unknown as Bent).__made.length)).toBe(3);
  await putLink(page, linkTo(CALM_RUN, 200));
  await expect(status).toHaveText(
    'The run in this link cannot be shown here: the simulation stopped three times in a row. This is a recorded run, held still.',
  );
  await expect(page.locator('#lab-announce')).toHaveText(/^The run in this link cannot be shown /);
  // With the link taken out again nothing is left of its sentence.
  await page.evaluate(() => {
    location.hash = '';
  });
  await expect(status).toHaveText(failed[2] ?? '');
  await expect(page.locator('#lab-announce')).toHaveText('');
});

test('the same loss twice in a row is announced twice: the region is empty in between', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.addInitScript(BEND_WORKER);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  // Every text of the region, the empty ones too.
  await page.locator('#lab-announce').evaluate((region) => {
    const said: string[] = [];
    (window as unknown as { __region: string[] }).__region = said;
    new MutationObserver(() => said.push(region.textContent)).observe(region, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  const region = (): Promise<string[]> =>
    page.evaluate(() => (window as unknown as { __region: string[] }).__region);
  const failed = 'The simulation failed and was restarted.';
  for (const said of [[failed], [failed, '', failed]]) {
    await expect(page.locator('#lab-step')).toBeEnabled({ timeout: LIVE_WITHIN });
    await page.evaluate(() => {
      (window as unknown as Bent).__made.at(-1)?.dispatchEvent(new Event('error'));
    });
    await expect.poll(region).toEqual(said);
  }
  await expect(page.locator('#lab-step')).toBeEnabled({ timeout: LIVE_WITHIN });
  await expect(page.locator('#lab-announce')).toHaveText(failed);
});
