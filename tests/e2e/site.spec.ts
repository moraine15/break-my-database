import { request as send } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { EXPECTED_CSP, EXPECTED_HEADERS, parseCsp } from '../support/expected-headers';
import { pages } from '../support/pages';

// The preview server speaks plain HTTP, so it leaves this one directive out.
const localPolicy = Object.fromEntries(
  Object.entries(EXPECTED_CSP).filter(([name]) => name !== 'upgrade-insecure-requests'),
);

// Every page the build produced. The not-found page is reached through an
// unknown address instead of its own.
const addresses = pages.filter(({ file }) => file !== '404.html').map(({ address }) => address);

/** The WCAG contrast ratio between two colours in the form rgb(r, g, b). */
function contrast(first: string, second: string): number {
  const luminance = (colour: string): number => {
    const [red = 0, green = 0, blue = 0] = (colour.match(/[\d.]+/g) ?? []).map((part) => {
      const channel = Number(part) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [lighter = 0, darker = 0] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

for (const path of addresses) {
  test(`${path} loads cleanly under the real policy`, async ({ page }) => {
    const problems: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
    });
    page.on('pageerror', (error) => problems.push(error.message));

    const response = await page.goto(path);
    expect(response?.status()).toBe(200);

    const headers = response?.headers() ?? {};
    for (const [name, value] of Object.entries(EXPECTED_HEADERS)) {
      expect(headers[name], name).toBe(value);
    }
    expect(parseCsp(headers['content-security-policy'] ?? '')).toEqual(localPolicy);

    await expect(page.locator('h1')).toHaveCount(1);
    const loaded = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts]
        .filter((face) => face.status === 'loaded')
        .map((face) => face.family);
    });
    expect(loaded.some((family) => family.includes('Besley'))).toBe(true);
    expect(loaded.some((family) => family.includes('Libre Franklin'))).toBe(true);

    expect(problems).toEqual([]);
  });
}

test.describe('accessibility', () => {
  // The checker injects its own script, which the site's policy rightly refuses,
  // so these pages are loaded with the policy bypassed. Nothing else is.
  test.use({ bypassCSP: true });

  for (const path of [...addresses, '/no-such-page']) {
    test(`${path} has no detectable accessibility problem`, async ({ page }) => {
      await page.goto(path);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });
  }
});

test('an unknown address answers 404 with the not-found page', async ({ page }) => {
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  await expect(page.locator('h1')).toHaveText('Page not found');
});

test('other forms of an address redirect to the clean one', async ({ request }) => {
  for (const form of ['/colophon/', '/colophon.html']) {
    const response = await request.get(form, { maxRedirects: 0 });
    expect(response.status(), form).toBe(308);
    expect(response.headers().location, form).toBe('/colophon');
  }
});

/**
 * Asks the preview server for a path exactly as written. A browser, and
 * Playwright's own client, would tidy the path before sending it.
 */
function ask(baseURL: string | undefined, path: string): Promise<[number, string | undefined]> {
  const { hostname, port } = new URL(baseURL ?? '');
  return new Promise((resolve, reject) => {
    send({ hostname, port, path }, (response) => {
      response.resume();
      resolve([response.statusCode ?? 0, response.headers.location]);
    })
      .on('error', reject)
      .end();
  });
}

test('the preview server never serves a file from outside dist', async ({ baseURL }) => {
  for (const path of [
    '/../package.json',
    '/%2e%2e/package.json',
    '/..%2fpackage.json',
    '/..%5cpackage.json',
    '/%2e%2e%2fpackage.json',
    '/.%2e/vercel.json',
    '/assets/..%2f..%2fvercel.json',
  ]) {
    expect(await ask(baseURL, path), path).toEqual([404, undefined]);
  }
});

test('the preview server keeps an odd path encoded, on its own site, and keeps running', async ({
  baseURL,
}) => {
  const answers: [path: string, status: number, location?: string][] = [
    ['/%E4%B8%AD/', 308, '/%E4%B8%AD'],
    ['/caf%C3%A9/', 308, '/caf%C3%A9'],
    ['/x%0d%0aSet-Cookie:%20a=b/', 308, '/x%0d%0aSet-Cookie:%20a=b'],
    ['/%2f%2fexample.com/', 308, '/%2f%2fexample.com'],
    ['//example.com/', 404],
    ['/\\example.com/', 404],
    ['/%zz', 400],
  ];
  for (const [path, status, location] of answers) {
    expect(await ask(baseURL, path), path).toEqual([status, location]);
  }
  expect(await ask(baseURL, '/')).toEqual([200, undefined]);
});

test('the page reads with scripts turned off', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText('Break my database');
  await expect(page.locator('footer')).toContainText('Made by Pierce Josse');
  await context.close();
});

test('keyboard focus shows a ring that stands out from the page', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Tab');
  const focus = await page.evaluate(() => {
    const focused = document.activeElement ?? document.body;
    const ring = getComputedStyle(focused);
    return {
      tag: focused.tagName,
      style: ring.outlineStyle,
      width: ring.outlineWidth,
      colour: ring.outlineColor,
      paper: getComputedStyle(document.body).backgroundColor,
    };
  });
  expect(focus.tag).toBe('A');
  expect(focus.style).not.toBe('none');
  expect(Number.parseFloat(focus.width)).toBeGreaterThanOrEqual(2);
  // An opaque colour, at the contrast WCAG asks of a control's outline.
  expect(focus.colour).toMatch(/^rgb\(/);
  expect(contrast(focus.colour, focus.paper)).toBeGreaterThanOrEqual(3);
});
