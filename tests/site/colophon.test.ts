import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { headerRows, packageRows } from '../../src/build/colophon.ts';
import { rendered } from '../support/component.ts';

// The colophon's two tables are read from the project's own files: a header or a package without a
// line, and a line for one that is gone, stop the build.

const vercel = readFileSync('vercel.json', 'utf8');
const manifest = readFileSync('package.json', 'utf8');

describe('the table of the response headers', () => {
  const rules = (headers: { key: string; value: string }[]): string =>
    JSON.stringify({ headers: [{ source: '/(.*)', headers }] });

  it('has a row for each header of vercel.json, with its value as it is sent', () => {
    const { headers } = JSON.parse(vercel) as {
      headers: { headers: { key: string; value: string }[] }[];
    };
    const sent = headers.flatMap((rule) => rule.headers);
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
    expect(line(vercel)?.does).toBe('Stops other sites loading these files into their own pages.');
    expect(line(again('Cross-Origin-Resource-Policy'))).toEqual({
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

describe('the table of the packages', () => {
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
  const plain = (html: string): string => html.replaceAll(/<[^>]*>/g, ' ').replaceAll(/\s+/g, ' ');

  it('are promised in one sentence while there are none', async () => {
    const html = await rendered(COMPONENT, { rows: [] });
    expect(plain(html).trim()).toBe(
      'The checks by outside tools are run on the live site at launch, and their results are printed here with their dates.',
    );
  });

  it('are a table as soon as there is one', async () => {
    const html = await rendered(COMPONENT, {
      rows: [
        { tool: 'A tool', href: 'https://example.com/scan', result: 'A+', day: '2026-12-30' },
        { tool: 'pnpm bench', href: null, result: '1 event per second', day: '2027-01-02' },
      ],
    });
    expect(html).toContain('<a href="https://example.com/scan">A tool</a>');
    expect(plain(html)).toContain('These were run on the live site by hand.');
    expect(plain(html)).toMatch(
      /A tool A\+ 30 December 2026 pnpm bench 1 event per second 2 January 2027/,
    );
  });
});
