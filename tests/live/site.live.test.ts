import { describe, expect, it } from 'vitest';
import { site } from '../../src/site.config';
import { EXPECTED_CSP, expectedHeaders, parseCsp } from '../support/expected-headers';
import { ask } from './ask';

const get = (path: string): Promise<Response> => ask(`${site.url}${path}`);

const read = async (path: string): Promise<string> => (await get(path)).text();

/** The paths of the addresses a sitemap lists. */
const listed = (sitemap: string): string[] =>
  [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => new URL(match[1] ?? '').pathname);

/** The same-site paths a page or a stylesheet names. */
const named = (text: string): string[] =>
  [...text.matchAll(/(?:href|src)="(\/[^"]*)"|url\(["']?(\/[^"')]+)/g)].map(
    (match) => match[1] ?? match[2] ?? '',
  );

/** The path of the social image a page names, by its whole address. */
const social = (html: string): string[] =>
  [...html.matchAll(/<meta property="og:image" content="([^"]+)">/g)].map(
    (match) => new URL(match[1] ?? '').pathname,
  );

// These ask the live site for its real responses, so they run only with
// LIVE=1: after a production deployment, once a week, and by hand. The time limit leaves room for
// three connections that each take ten seconds to fail.
describe.skipIf(process.env.LIVE !== '1')('the live site', { timeout: 60_000 }, () => {
  // The colophon says every page and file comes with these headers. This is
  // the proof: the pages the sitemap lists, the files they load, the social
  // images they name, the files for crawlers and researchers, and the
  // not-found page.
  it('sends every security header with every page and file', async () => {
    const sitemaps = listed(await read('/sitemap-index.xml'));
    const pages = (await Promise.all(sitemaps.map(read))).flatMap(listed);
    const paths = new Set([
      ...pages,
      ...sitemaps,
      '/sitemap-index.xml',
      '/robots.txt',
      '/.well-known/security.txt',
      '/no-such-page',
    ]);
    for (const text of await Promise.all(pages.map(read))) {
      for (const path of [...named(text), ...social(text)]) paths.add(path);
    }
    const sheets = [...paths].filter((path) => path.endsWith('.css'));
    for (const text of await Promise.all(sheets.map(read))) {
      for (const path of named(text)) paths.add(path);
    }
    expect(pages).toContain('/');
    expect(sheets.length).toBeGreaterThan(0);
    expect([...paths].some((path) => path.endsWith('.woff2'))).toBe(true);
    expect([...paths].some((path) => path.startsWith('/social/'))).toBe(true);

    for (const path of paths) {
      const response = await get(path);
      for (const [name, value] of Object.entries(expectedHeaders(path))) {
        expect(response.headers.get(name), `${path} ${name}`).toBe(value);
      }
      const policy = parseCsp(response.headers.get('content-security-policy') ?? '');
      expect(policy, path).toEqual(EXPECTED_CSP);
    }
  });

  it('keeps the pages out of search until launch', async () => {
    const html = await read('/');
    expect(html.includes('<meta name="robots" content="noindex">')).toBe(!site.indexable);
  });

  it('redirects the other forms of an address', async () => {
    for (const form of ['/colophon/', '/colophon.html']) {
      const response = await get(form);
      expect(response.status, form).toBe(308);
      const target = new URL(response.headers.get('location') ?? '', site.url);
      expect(target.pathname, form).toBe('/colophon');
    }
  });

  it('answers 404 for an unknown address', async () => {
    // The workflow's manual start can ask for a failure, to see that one is reported.
    if (process.env.FAIL_ON_PURPOSE === 'true') {
      throw new Error('This failure was asked for: the check was started with fail_on_purpose.');
    }
    const response = await get('/no-such-page');
    expect(response.status).toBe(404);
    expect(await response.text()).toContain('Page not found');
  });

  it('serves security.txt well before it expires, robots.txt and the sitemap', async () => {
    const security = await get('/.well-known/security.txt');
    expect(security.status).toBe(200);
    expect(security.headers.get('content-type')).toMatch(/^text\/plain/);
    const text = await security.text();
    expect(text).toMatch(/^Contact: https:/m);
    const daysLeft =
      (Date.parse(/^Expires: (.+)$/m.exec(text)?.[1] ?? '') - Date.now()) / 86_400_000;
    expect(daysLeft).toBeGreaterThan(30);

    expect(await read('/robots.txt')).toContain(`Sitemap: ${site.url}/sitemap-index.xml`);
    expect((await get('/sitemap-index.xml')).status).toBe(200);
  });

  it('moves plain HTTP to HTTPS', async () => {
    const response = await ask(`${site.url.replace('https://', 'http://')}/`);
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe(`${site.url}/`);
  });
});
