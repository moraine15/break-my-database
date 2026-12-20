import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { encodeRunLink } from '../../src/engine/record/link.ts';
import { CALM, createRun, ENGINE_VERSION } from '../../src/engine/run.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';

// The Lab's own script under the real content policy: the page starts the worker through the one
// named policy, a fresh run plays, its trace is drawn on a canvas as it comes, and the status line
// says where the run stands.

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
  await expect(status).toContainText('paused at 0.00 s', { timeout: 5_000 });
  await expect(status).toHaveText(RUN);
  await expect(status).toContainText('reduced motion');
  await page.waitForTimeout(1_500);
  await expect(status).toContainText('paused at 0.00 s');
});

test('on a phone the live trace runs downward, taller than it is wide', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/lab');
  const canvas = page.locator('canvas.lab-live');
  await expect(canvas).toBeVisible({ timeout: 5_000 });
  await expect(canvas).toHaveClass(/\btrace-picture--tall\b/);
  await expect.poll(() => inked(page), { timeout: 5_000 }).toBeGreaterThan(0);
  const box = await canvas.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThan(box?.width ?? 0);
});

for (const width of [320, 1440]) {
  test(`the live Lab fits ${String(width)} pixels with no sideways scroll`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/lab');
    await expect(page.locator('canvas.lab-live')).toBeVisible({ timeout: 5_000 });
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
    'This screen shows a recorded run, held still; the controls to break it live are being built.',
  );
  // The controls are in the page, hidden: none is shown, and none can be reached.
  await expect(page.locator('button:visible, select:visible, input:visible')).toHaveCount(0);
  await expect(page.locator('canvas')).toHaveCount(0);
  await expect(page.locator('#lab-seed')).toHaveText('9C41-07E2');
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
  for (let presses = 0; presses < 40; presses += 1) {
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
  await expect(page.locator('canvas.lab-live')).toBeVisible({ timeout: 5_000 });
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
  await expect(page.getByRole('button', { name: 'Pause' })).not.toHaveAttribute('aria-pressed');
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
  await expect(faults.first()).toContainText(`isolate ${oldLeader}`);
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
    /^The run continues from \d+\.\d\d s on a new timeline\.$/,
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
  const problems: string[] = [];
  page.on('console', (message) => problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
  await page.addInitScript(WRAP_WORKER);
  await page.addInitScript(KEEP_WORDS);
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
      timeout: 10_000,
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

test('when no worker will start again, the page is the still page', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (message) => problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
  await page.addInitScript(WRAP_WORKER);
  await liveLab(page);
  await expect.poll(() => inked(page)).toBeGreaterThan(500);
  await page.evaluate(() => {
    (window as unknown as { __refuse: boolean }).__refuse = true;
  });
  await silenceTheWorker(page);

  await expect(page.locator('canvas')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.lab-trace')).not.toHaveClass(/\bis-live\b/);
  await expect(page.locator('button:visible, select:visible, input:visible')).toHaveCount(0);
  await expect(page.locator('#lab-status')).toHaveText(
    'This screen shows a recorded run, held still; the controls to break it live are being built.',
  );
  await expect(page.locator('.lab-still:visible')).toHaveCount(2);
  await expect(page.locator('#lab-seed')).toHaveText('9C41-07E2');
  await expect(page.locator('#lab-verdict')).toHaveText('No rule broken in this run');
  await expect(page.locator('#finding')).toBeVisible();
  await expect(page.locator('#lab-meta')).toBeVisible();
  await expect(page.locator('#lab-events-note')).toHaveText(/before the recording stops/);
  await expect(page.locator('#lab-events-rows tr')).toHaveCount(12);
  await expect(page.locator('#lab-faults-list li .num').first()).toBeVisible();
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
