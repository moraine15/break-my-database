import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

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
  await expect(page.locator('button')).toHaveCount(0);
  await expect(page.locator('canvas')).toHaveCount(0);
  await context.close();
});
