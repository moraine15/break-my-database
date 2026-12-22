import { defineConfig } from '@playwright/test';

// A second checkout on the same machine sets PREVIEW_PORT to a port of its own. On the shared one,
// reuseExistingServer below would find the first checkout's server and test that site instead.
const port = Number(process.env.PREVIEW_PORT ?? 4322);
const onCi = Boolean(process.env.CI);

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: onCi,
  reporter: onCi ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: `http://127.0.0.1:${String(port)}` },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: `node tools/serve-dist.mjs --port ${String(port)}`,
    url: `http://127.0.0.1:${String(port)}`,
    reuseExistingServer: !onCi,
  },
});
