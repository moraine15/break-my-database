import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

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
  const events = /([\d,]+) events?\.$/.exec(said)?.[1];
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
  await expect(page.getByRole('button', { name: 'Pause' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('slider', { name: 'Time' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Speed' })).toHaveValue('twentieth');
});

test('by keyboard: pause, step, go back, change the speed and play', async ({ page }) => {
  await liveLab(page);
  const status = page.locator('#lab-status');

  // The space bar pauses.
  await leaveControls(page);
  await page.keyboard.press('Space');
  await expect(status).toContainText('paused at');
  await expect(page.locator('#lab-play')).toHaveText('Play');
  await expect(page.locator('#lab-play')).toHaveAttribute('aria-pressed', 'false');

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
