import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { headerRows, packageRows } from '../../src/build/colophon.ts';
import { rendered } from '../support/component.ts';
import { EXPECTED_HEADERS } from '../support/expected-headers.ts';
import { wordsOf } from '../support/words.ts';

// The colophon's two lists are read from the project's own files: a header or a package without a
// line, and a line for one that is gone, stop the build.

const vercel = readFileSync('vercel.json', 'utf8');
const manifest = readFileSync('package.json', 'utf8');

describe('the list of the response headers', () => {
  const rules = (headers: { key: string; value: string }[]): string =>
    JSON.stringify({ headers: [{ source: '/(.*)', headers }] });

  it('has a row for each header of vercel.json, with its value as it is sent', () => {
    const { headers } = JSON.parse(vercel) as {
      headers: { headers: { key: string; value: string }[] }[];
    };
    // A name sent again by a later rule has one row, with the value of the rule for every address.
    const sent = headers
      .flatMap((rule) => rule.headers)
      .filter(({ key }, place, all) => all.findIndex((other) => other.key === key) === place);
    expect(headerRows(vercel).map(({ name, value }) => ({ key: name, value }))).toEqual(sent);
    for (const { does } of headerRows(vercel)) expect(does).toMatch(/^[A-Z].+\.$/);
  });

  it('stops the build for a header without a line', () => {
    expect(() => headerRows(rules([{ key: 'X-New', value: 'on' }]))).toThrow(
      'the colophon has no line for the header X-New',
    );
  });

  it('stops the build for a line whose header is gone', () => {
    expect(() => headerRows(rules([{ key: 'X-Frame-Options', value: 'DENY' }]))).toThrow(
      'the colophon has a line for the header Content-Security-Policy, which vercel.json does not send',
    );
  });

  // A later rule may send a header again with another value, for some addresses only.
  const again = (key: string): string => {
    const config = JSON.parse(vercel) as { headers: { source: string; headers: unknown[] }[] };
    config.headers.push({ source: '/social/(.*)', headers: [{ key, value: 'cross-origin' }] });
    return JSON.stringify(config);
  };

  it('names the exception once a second rule makes it true, and not before', () => {
    const line = (text: string) =>
      headerRows(text).find(({ name }) => name === 'Cross-Origin-Resource-Policy');
    const { headers } = JSON.parse(vercel) as { headers: { source: string }[] };
    const before = headers.filter(({ source }) => source !== '/social/(.*)');
    expect(line(JSON.stringify({ headers: before }))?.does).toBe(
      'Stops other sites loading these files into their own pages.',
    );
    expect(line(vercel)).toEqual({
      name: 'Cross-Origin-Resource-Policy',
      value: 'same-origin',
      does: 'Stops other sites loading these files into their own pages. The social preview images are the exception.',
    });
  });

  it('stops the build for an exception that it has no words for', () => {
    expect(() => headerRows(again('X-Frame-Options'))).toThrow(
      'a second rule of vercel.json sends X-Frame-Options, and the colophon has no words for that',
    );
  });
});

describe('the list of the packages', () => {
  it('has a row for each development dependency, with its reason', () => {
    const { devDependencies } = JSON.parse(manifest) as { devDependencies: object };
    const rows = packageRows(manifest);
    expect(rows.map(({ name }) => name).sort()).toEqual(Object.keys(devDependencies).sort());
    for (const { why } of rows) expect(why).toMatch(/^[A-Z].+\.$/);
  });

  it('stops the build for a package without a reason, and for a reason without a package', () => {
    expect(() => packageRows('{ "devDependencies": { "left-pad": "1" } }')).toThrow(
      'the colophon has no line for the package left-pad',
    );
    expect(() => packageRows('{ "devDependencies": { "astro": "7" } }')).toThrow(
      'the colophon has a line for the package @astrojs/sitemap, which package.json does not list',
    );
  });

  it('stops the build when a visitor would receive a package: the page says that none is', () => {
    expect(() => packageRows('{ "dependencies": { "left-pad": "1" } }')).toThrow(
      'the colophon says that there is no runtime dependency',
    );
  });
});

describe('the results measured at launch', { timeout: 60_000 }, () => {
  const COMPONENT = '/src/components/Measured.astro';
  const plain = (html: string): string => wordsOf(html, ' ').replaceAll(/\s+/g, ' ');

  it('are promised in one sentence while there are none', async () => {
    const html = await rendered(COMPONENT, { rows: [] });
    expect(plain(html).trim()).toBe(
      'The checks by outside tools are run on the live site at launch, and their results are printed here with their dates.',
    );
  });

  it('are a list as soon as there is one', async () => {
    const html = await rendered(COMPONENT, {
      rows: [
        { tool: 'A tool', href: 'https://example.com/scan', result: 'A+', day: '2026-12-30' },
        { tool: 'pnpm bench', href: null, result: '1 event per second', day: '2027-01-02' },
      ],
    });
    expect(html).toContain('<a href="https://example.com/scan">A tool</a>');
    expect(plain(html)).toContain('These were run on the live site by hand.');
    expect(html.match(/<dt>/g)).toHaveLength(2);
    expect(plain(html)).toMatch(
      /A tool A\+ 30 December 2026 pnpm bench 1 event per second 2 January 2027/,
    );
  });
});

it('the live check asks for every header of the list but Cache-Control, as the page says', () => {
  const asked = [...Object.keys(EXPECTED_HEADERS), 'content-security-policy'];
  const live = readFileSync('tests/live/site.live.test.ts', 'utf8');
  expect(live).toContain('Object.entries(expectedHeaders(path))');
  expect(live).toContain("'content-security-policy'");
  expect(live.toLowerCase()).not.toContain('cache-control');
  expect(
    headerRows(vercel)
      .map(({ name }) => name.toLowerCase())
      .filter((name) => !asked.includes(name)),
  ).toEqual(['cache-control']);
});

/** Each file of tests, and the lines of it that the colophon's list of limits repeats in words. */
const REPEATED: Readonly<Record<string, readonly string[]>> = {
  'tests/build/budget.test.ts': [
    'const BUDGET = 60 * 1024;',
    'weighs under 60 KB compressed, HTML and stylesheets together',
    'expect(weight).toBeLessThan(BUDGET);',
    "describe.each(['lab.html', 'index.html'])('the scripts of %s'",
    'hold none of the run loop, which is in the worker alone',
  ],
  // 1,000 decodes in 5,000 ms: 5 ms each.
  'tests/engine/record/link.test.ts': [
    'const text = encodeRunLink(longestLink());\n    const start = performance.now();\n    for (let turn = 0; turn < 1000; turn += 1) {',
    'expect(performance.now() - start).toBeLessThan(5000);',
  ],
  'tests/e2e/site.spec.ts': [
    "for (const path of [...addresses, '/no-such-page']) {\n    test(`${path} has no detectable accessibility problem`",
    "for (const path of ['/', '/lab']) {\n  test(`every focusable element on ${path} shows a ring",
    'expect(Number.parseFloat(ring.width), ring.name).toBeGreaterThanOrEqual(2);',
    'expect(contrast(ring.colour, ring.ground), ring.name).toBeGreaterThanOrEqual(3);',
    // The home page, then the Lab.
    'for (const width of [320, 768, 1440]) {\n    test(`fits ${String(width)} pixels with no sideways scroll',
    'for (const width of [320, 1440]) {\n    test(`fits ${String(width)} pixels with no sideways scroll`',
    "for (const path of ['/', '/lab']) {\n  test(`${path} has no sideways scroll at 640 pixels, a 1280 window at 200% zoom`",
    'setViewportSize({ width: 640, height: 900 })',
    'holds the title, the action and the trace with scripts turned off',
    'holds the run, its finding and its panels with scripts turned off',
  ],
  'tests/e2e/lab.spec.ts': [
    'by keyboard: pause, step, speed, cut off the leader, go back and change the past',
    'the live Lab passes the accessibility check with its controls shown',
    "['lab-back', 'lab-play', 'lab-step', 'lab-speed', 'lab-time', 'lab-cut']",
    'expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(44);',
    'expect(box?.width ?? 0, id).toBeGreaterThanOrEqual(44);',
    'expect(Math.min(box.width, box.height), id).toBeGreaterThanOrEqual(24);',
    'with reduced motion asked for, the run stays paused at its start and says so',
  ],
  'pnpm-workspace.yaml': ['minimumReleaseAge: 10080'],
};

it.each(Object.entries(REPEATED))('%s still says what the colophon repeats', (file, lines) => {
  const text = readFileSync(file, 'utf8');
  for (const line of lines) expect(text).toContain(line);
});

it('the page prints those limits, in its own words', () => {
  const page = readFileSync('src/pages/colophon.astro', 'utf8').replaceAll(/\s+/g, ' ');
  for (const limit of [
    'weigh under 60&nbsp;KB compressed',
    'under 5&nbsp;ms, on average over 1,000 decodes',
    'at least 2 pixels wide, with a contrast of at least 3 to 1',
    'at least 44 pixels each way, and no control is under 24',
    'at 320 pixels wide, or in a 1,280-pixel window at 200% zoom',
  ]) {
    expect(page).toContain(limit);
  }
});

it('no package is on the list of those that may run an install script, or skips the seven days', () => {
  // The names of both settings, now and in the versions of pnpm before.
  const setting = /allowBuilds|onlyBuiltDependencies|minimumReleaseAgeExclude/;
  expect(readFileSync('pnpm-workspace.yaml', 'utf8')).not.toMatch(setting);
  expect(manifest).not.toMatch(setting);
});
