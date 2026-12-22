import { defineConfig } from '@playwright/test';
import { previewPort } from './tests/support/preview-port';

// A second checkout on the same machine sets PREVIEW_PORT to a port of its own. On the shared one,
// reuseExistingServer below would find the first checkout's server and test that site instead.
const port = previewPort(process.env.PREVIEW_PORT);
const onCi = Boolean(process.env.CI);

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: onCi,
  reporter: onCi ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: `http://127.0.0.1:${String(port)}` },
  // The whole suite runs in Chromium. The other two engines run only the file that proves a run is
  // the same run in every engine, and that the Lab works under the content policy in each.
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', use: { browserName: 'firefox' }, testMatch: 'engines.spec.ts' },
    { name: 'webkit', use: { browserName: 'webkit' }, testMatch: 'engines.spec.ts' },
  ],
  webServer: {
    command: `node tools/serve-dist.mjs --port ${String(port)}`,
    url: `http://127.0.0.1:${String(port)}`,
    reuseExistingServer: !onCi,
  },
});
