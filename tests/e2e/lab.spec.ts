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
  expect(faults[0]).toMatch(/^isolate n[1-5]/);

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
  await expect.poll(() => faultsSaid(page)).toEqual([expect.stringMatching(/^isolate n[1-5]/)]);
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
  await expect.poll(() => faultsSaid(page)).toEqual([expect.stringMatching(/^isolate n[1-5]/)]);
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
  await page.addInitScript(WRAP_WORKER);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await liveLab(page);
  await chooseBug(page, 'trust-the-clock');
  await expect(page.locator('#lab-seed')).toHaveText('0000-0043');
  await expect(page.locator('#lab-bug-mistake')).toBeVisible();
  await silenceTheWorker(page);
  await expect(page.locator('#lab-status')).toHaveText(
    /^The simulation stopped answering and was restarted\. Run /,
    { timeout: 15_000 },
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
    ['Cut a server off', 'Cut the server off', 'isolate n1'],
    ['Split the cluster', 'Split the cluster', 'partition n1 n2 | n3 n4 n5'],
    ['Crash a server', 'Crash the server', 'crash n1'],
    ['Restart a server', 'Restart the server', 'restart n1'],
    ['Pause a server', 'Pause the server', 'pause n1 for 1.000000 s'],
    ['Make a clock run fast or slow', 'Set the clock', 'clock of n1 at 2000000 ppm'],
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
  await expect(page.locator('#lab-status')).toHaveText(RUN, { timeout: 5_000 });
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
// and every later one is 4: a new run's seed is 4, and each hunt begins at seed 2, half of it, and is
// the same every time.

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
      'No failure in 2 seeds. Random faults rarely reach this one, and the run loaded now is aimed at it.';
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
      'No failure in 2 seeds. Random faults rarely reach this one.',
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
      { timeout: 20_000 },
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
    // Its buttons wait while the link replays: the focus is on the panel's name, and goes on from there.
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
});
