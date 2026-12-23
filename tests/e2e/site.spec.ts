import { request as send } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { caption, finding } from '../../src/picture/model.ts';
import { recordedRun } from '../../src/build/recorded-run.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import { EXPECTED_CSP, EXPECTED_HEADERS, parseCsp } from '../support/expected-headers';
import { metas } from '../support/meta-tags';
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

/**
 * Keeps `/` and `/lab` the still pages they are built as: with no worker the live picture never
 * takes the still one's place, so a test does not find the one and then look at the other.
 */
async function holdStill(page: Page): Promise<void> {
  await page.route(/\/_astro\/worker-[\w-]+\.js$/, (route) => route.abort());
}

test.describe('accessibility', () => {
  for (const path of [...addresses, '/no-such-page']) {
    test(`${path} has no detectable accessibility problem`, async ({ page }) => {
      await holdStill(page);
      await page.goto(path);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });
  }
});

test('only the social images may be shown by other sites', async ({ request }) => {
  const policy = async (path: string) => {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    return response.headers()['cross-origin-resource-policy'];
  };
  for (const { html } of pages) {
    const [image] = metas(html, 'og:image');
    if (image !== undefined) expect(await policy(new URL(image).pathname)).toBe('cross-origin');
  }
  for (const path of ['/', '/lab', '/favicon.svg', '/apple-touch-icon.png']) {
    expect(await policy(path)).toBe('same-origin');
  }
});

test('an unknown address answers 404 with the not-found page', async ({ page }) => {
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  await expect(page.locator('h1')).toHaveText('Page not found');
  // Three ways on, in the folder with its tab.
  const folder = page.locator('.page-folder');
  await expect(folder.locator('.page-tab')).toHaveText('404');
  await expect(folder.getByRole('link')).toHaveText(['The Lab', 'Cases', 'The home page']);
  for (const [name, path] of [
    ['The Lab', '/lab'],
    ['Cases', '/cases'],
    ['The home page', '/'],
  ] as const) {
    await expect(folder.getByRole('link', { name, exact: true })).toHaveAttribute('href', path);
  }
});

test('the credits at the foot keep to the measure on a wide screen', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto('/');
  const lines = await page.locator('.card-credits li').evaluateAll((credits) =>
    credits.map((credit) => {
      const words = document.createRange();
      words.selectNodeContents(credit);
      const tops = [...words.getClientRects()].map(({ bottom }) => Math.round(bottom));
      return { letters: credit.textContent.trim().length, lines: new Set(tops).size };
    }),
  );
  expect(lines).toHaveLength(2);
  for (const { letters, lines: count } of lines) expect(letters / count).toBeLessThan(90);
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

for (const path of ['/', '/lab', '/cases', '/no-such-page']) {
  test(`${path} ends with the back of the card, one landmark beside the page's one main part`, async ({
    page,
  }) => {
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      await expect(page.getByRole('contentinfo')).toHaveCount(1);
      await expect(page.getByRole('main')).toHaveCount(1);
      const foot = page.getByRole('contentinfo');
      await expect(foot.getByRole('heading', { name: 'Report what breaks' })).toBeVisible();
      // The stamp is an ornament: the words say all there is to say.
      await expect(foot.getByRole('img')).toHaveCount(0);
      const measured = await foot.evaluate(async (footer) => {
        await document.fonts.ready;
        const heading = document.createRange();
        const words = footer.querySelector('h2');
        if (words !== null) heading.selectNodeContents(words);
        return {
          lines: new Set([...heading.getClientRects()].map(({ top }) => Math.round(top))).size,
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          // A link in the address block is a target of its own; those inside a sentence are not.
          small: [...footer.querySelectorAll('address a')]
            .map((link) => link.getBoundingClientRect())
            .filter(({ width: across, height }) => across < 44 || height < 24).length,
        };
      });
      expect(measured, String(width)).toEqual({ lines: expect.any(Number), sideways: 0, small: 0 });
      expect(measured.lines, String(width)).toBeLessThanOrEqual(2);
    }
  });
}

test('the page reads with scripts turned off', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText('Break my database');
  await expect(page.locator('footer')).toContainText('Made by Pierce Josse');
  await context.close();
});

test.describe('the first screen', () => {
  test('holds the title, the action and the trace with scripts turned off', async ({ browser }) => {
    // The caption says the same of any window that holds the cut and the election.
    const words = caption(recordedRun(), { from: micros(0), to: recordedRun().until });
    const said = `${words} No acknowledged write lost in this run, and one order explains every answer.`;
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto('/');

    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('h1')).toHaveText('Break my database');
    const action = page.getByRole('link', { name: 'Break it', exact: true });
    await expect(action).toHaveCount(1);
    await expect(action).toHaveAttribute('href', '/lab');

    const trace = page.locator('#trace svg[role="img"]').and(page.getByRole('img'));
    await expect(trace).toHaveCount(1);
    // The picture is described by the words beside it, which whoever cannot see it hears once.
    await expect(page.locator('#trace-caption')).toHaveText(said);
    await expect(trace).toHaveAccessibleDescription(said);
    await expect(trace.locator('desc')).toHaveCount(0);
    await expect(page.locator('#trace-caption')).toBeVisible();
    await context.close();
  });

  test('has no wordmark in the bar, where the headline is the name; every other page links home with it', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('.bar-name')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Break My Database', exact: true })).toHaveCount(0);
    for (const path of ['/lab', '/colophon']) {
      await page.goto(path);
      await expect(
        page.getByRole('link', { name: 'Break My Database', exact: true }),
      ).toHaveAttribute('href', '/');
    }
  });

  test('has a tab for each of the five sections, the open folder last', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.folder-tab')).toHaveText([
      'Numbers',
      'Cases',
      'Method',
      'Runs',
      'Lab',
    ]);
    await expect(page.locator('.folder-tab').getByRole('link')).toHaveCount(5);
  });

  for (const width of [320, 768, 1440]) {
    test(`fits ${String(width)} pixels with no sideways scroll and a headline of two lines at most`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/');
      await page.evaluate(() => document.fonts.ready);
      const measured = await page.evaluate(() => {
        const title = document.querySelector('h1');
        if (title === null) return null;
        const style = getComputedStyle(title);
        const padding =
          Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
        return {
          page: document.documentElement.scrollWidth,
          view: document.documentElement.clientWidth,
          // The lines alone, without the room kept around them.
          height: title.getBoundingClientRect().height - padding,
          line: Number.parseFloat(style.lineHeight),
        };
      });
      expect(measured).not.toBeNull();
      expect(measured?.page).toBeLessThanOrEqual(measured?.view ?? 0);
      expect(measured?.height).toBeLessThanOrEqual((measured?.line ?? 0) * 2 + 1);
    });
  }
});

test.describe('the Lab', () => {
  test('holds the run, its finding and its panels with scripts turned off', async ({ browser }) => {
    const run = recordedRun();
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto('/lab');

    await expect(page.locator('h1')).toHaveCount(1);
    // The recording has stopped: the verdict is for the whole run, and it is not a control.
    const verdict = page.getByText('No rule broken in this run', { exact: true });
    await expect(verdict).toBeVisible();
    // The one finding, in one sentence, and right under it what this screen is.
    const said = page.locator('.lab-finding');
    await expect(said).toHaveText(finding(run));
    const still = page.locator('.lab-finding + p');
    await expect(still).toContainText('recorded run, held still');

    const trace = page.getByRole('img', { name: /^The trace of run/ });
    await expect(trace).toHaveCount(1);
    await expect(trace).toHaveAccessibleDescription(finding(run));

    // Running text in the screen's own size and full ink; the verdict is not a block of ink.
    const looks = await page.evaluate(() => {
      const style = (selector: string) => {
        const found = document.querySelector(selector);
        return found === null ? null : getComputedStyle(found);
      };
      return {
        still: style('.lab-finding + p')?.fontSize,
        stillColour: style('.lab-finding + p')?.color,
        cell: style('.lab-table tbody td')?.fontSize,
        ink: style('.lab')?.color,
        verdictGround: style('.lab-verdict')?.backgroundColor,
      };
    });
    expect(looks.still).toBe(looks.cell);
    expect(looks.stillColour).toBe(looks.ink);
    expect(looks.verdictGround).not.toBe(looks.ink);
    await expect(page.getByRole('list', { name: 'Key' })).toContainText('lost or dropped');
    await expect(page.getByRole('list', { name: 'Key' })).not.toContainText('refused');

    const cluster = page.getByRole('table', { name: 'Cluster now' });
    await expect(cluster.locator('tbody tr')).toHaveCount(5);
    const roles = await cluster.locator('tbody tr td:nth-child(2)').allTextContents();
    expect(roles.filter((role) => role.trim() === 'leader')).toHaveLength(1);

    await expect(page.getByRole('list', { name: 'Faults' }).getByRole('listitem')).toHaveCount(2);
    // The five rules, then the checker's answer with the number of operations it checked.
    const rules = page.getByRole('list', { name: 'Verdict' }).getByRole('listitem');
    await expect(rules).toHaveCount(6);
    for (const rule of await rules.allTextContents()) {
      expect(rule.trim()).toMatch(/held$/);
    }
    const answered = run.operations.filter((operation) => operation.result !== null).length;
    await expect(rules.last()).toHaveText(
      new RegExp(`^\\s*Answers linearizable\\s+${String(answered)} checked\\s+held\\s*$`),
    );
    await expect(page.getByRole('table', { name: 'Events' }).locator('tbody tr')).toHaveCount(12);
    await expect(page.getByRole('heading', { name: 'Planted bug' })).toBeVisible();

    // A still screen: no control that does nothing. The live controls are in the page, hidden.
    await expect(page.locator('button:visible, select:visible, input:visible')).toHaveCount(0);
    await expect(page.getByRole('button')).toHaveCount(0);
    await context.close();
  });

  for (const width of [320, 1440]) {
    test(`fits ${String(width)} pixels with no sideways scroll`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/lab');
      await page.evaluate(() => document.fonts.ready);
      const scroll = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth,
        view: document.documentElement.clientWidth,
      }));
      expect(scroll.page).toBeLessThanOrEqual(scroll.view);
    });
  }

  test('has no detectable accessibility problem on a phone, where the trace runs downward', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      bypassCSP: true,
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    await holdStill(page);
    await page.goto('/lab');
    await expect(page.getByRole('img', { name: /^The trace of run/ })).toHaveCount(1);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await context.close();
  });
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

test('with reduced motion a change of state is there at once: no colour in between is ever shown', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/lab');
  // The live page, at rest at its start: nothing else changes the badge.
  await expect(page.locator('#lab-verdict')).toHaveText('No rule broken so far', {
    timeout: 15_000,
  });
  await expect(page.locator('#lab-step')).toBeEnabled();
  // By keyboard, so that the focus shows its ring.
  await page.keyboard.press('Tab');
  const seen = await page.evaluate(async () => {
    const badge = document.getElementById('lab-verdict');
    // A slider's own colour, which its ring starts from, is the browser's black.
    const field = document.getElementById('lab-time');
    if (badge === null || field === null) throw new Error('no badge or no field');
    const looks = () => ({
      ring: getComputedStyle(field).outlineColor,
      badge: getComputedStyle(badge).color,
    });
    const before = looks();
    field.focus();
    badge.classList.toggle('is-broken');
    // In the same task as the change, and then when any transition is long over.
    const atOnce = looks();
    const moving = document
      .getAnimations()
      .filter((animation) => animation instanceof CSSTransition).length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { before, atOnce, moving, after: looks() };
  });
  // Both change, or this would show nothing.
  expect(seen.after.badge).not.toBe(seen.before.badge);
  expect(seen.after.ring).not.toBe(seen.before.ring);
  expect(seen.atOnce).toEqual(seen.after);
  expect(seen.moving).toBe(0);
});

for (const path of ['/', '/lab']) {
  test(`every focusable element on ${path} shows a ring that stands out from what is behind it`, async ({
    page,
  }) => {
    // The live page, at rest: its controls are there, and nothing comes or goes under the Tab key.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(path);
    await expect(page.locator(path === '/lab' ? '#lab-play' : '#break-it')).toBeVisible({
      timeout: 15_000,
    });
    let seen = 0;
    // Tab until the focus comes round again; a page has fewer than eighty stops.
    for (let stop = 0; stop < 80; stop += 1) {
      await page.keyboard.press('Tab');
      const ring = await page.evaluate(() => {
        const focused = document.activeElement;
        const kept = window as unknown as { __ringed?: Set<Element> };
        kept.__ringed ??= new Set();
        if (focused === null || focused === document.body || kept.__ringed.has(focused)) {
          return null;
        }
        kept.__ringed.add(focused);
        const style = getComputedStyle(focused);
        // What the ring is seen against: the nearest ancestor with a background of its own.
        let behind = focused.parentElement;
        let ground = '';
        while (behind !== null && ground === '') {
          const colour = getComputedStyle(behind).backgroundColor;
          if (colour !== 'rgba(0, 0, 0, 0)' && colour !== 'transparent') ground = colour;
          behind = behind.parentElement;
        }
        return {
          name: `${focused.tagName} ${focused.textContent.trim()}`,
          style: style.outlineStyle,
          width: style.outlineWidth,
          colour: style.outlineColor,
          ground,
        };
      });
      if (ring === null) break;
      seen += 1;
      expect(ring.style, ring.name).not.toBe('none');
      expect(Number.parseFloat(ring.width), ring.name).toBeGreaterThanOrEqual(2);
      expect(ring.colour, ring.name).toMatch(/^rgb\(/);
      expect(contrast(ring.colour, ring.ground), ring.name).toBeGreaterThanOrEqual(3);
    }
    expect(seen).toBeGreaterThanOrEqual(path === '/lab' ? 40 : 4);
  });
}

for (const path of ['/', '/lab']) {
  test(`${path} has no sideways scroll at 640 pixels, a 1280 window at 200% zoom`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 640, height: 900 });
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    const scroll = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      view: document.documentElement.clientWidth,
    }));
    expect(scroll.page).toBeLessThanOrEqual(scroll.view);
  });

  test(`${path} shows the tall trace, time running downward, on a phone`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await holdStill(page);
    await page.goto(path);
    const trace = page.getByRole('img', { name: /^The trace of run/ });
    await expect(trace).toHaveCount(1);
    await expect(trace).toHaveClass(/\btrace-picture--tall\b/);
    // Asked again if the still picture gives way to the live one in between: it has no box then.
    await expect
      .poll(async () => {
        const box = await trace.boundingBox();
        return (box?.height ?? 0) > (box?.width ?? 0);
      })
      .toBe(true);
  });
}
