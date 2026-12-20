import { expect, test } from '@playwright/test';

// The Lab's own script under the real content policy: the page starts the worker through the one
// named policy, and the worker's answer replaces the still sentence with the live state.

test('the Lab runs its worker under the real policy and shows the live state', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(new URL(worker.url()).pathname));

  await page.goto('/lab');
  const status = page.locator('#lab-status');
  await expect(status).toContainText('paused at 0.00 s', { timeout: 5_000 });
  await expect(status).toHaveText(/^Run [0-9A-F]{4}-[0-9A-F]{4}, paused at 0\.00 s, 0 events\.$/);
  await expect(page.getByText('recorded run, held still')).toHaveCount(0);

  expect(workers).toHaveLength(1);
  expect(workers[0]).toMatch(/^\/_astro\/[\w-]+\.js$/);
  expect(problems).toEqual([]);
});

test('without script the Lab is the still page', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/lab');
  await expect(page.locator('#lab-status')).toHaveText(
    'This screen shows a recorded run, held still; the controls to break it live are being built.',
  );
  await expect(page.locator('button')).toHaveCount(0);
  await context.close();
});
