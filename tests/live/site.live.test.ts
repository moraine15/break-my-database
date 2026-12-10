import { describe, expect, it } from 'vitest';
import { site } from '../../src/site.config';
import { EXPECTED_CSP, EXPECTED_HEADERS, parseCsp } from '../support/expected-headers';

const get = (path: string): Promise<Response> =>
  fetch(`${site.url}${path}`, { redirect: 'manual' });

// These ask the live site for its real responses, so they run only with
// LIVE=1: after a production deployment, once a week, and by hand.
describe.skipIf(process.env.LIVE !== '1')('the live site', () => {
  it('answers the home page with every security header', async () => {
    const response = await get('/');
    expect(response.status).toBe(200);
    for (const [name, value] of Object.entries(EXPECTED_HEADERS)) {
      expect(response.headers.get(name), name).toBe(value);
    }
    expect(parseCsp(response.headers.get('content-security-policy') ?? '')).toEqual(EXPECTED_CSP);
    const html = await response.text();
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
    const response = await get('/no-such-page');
    expect(response.status).toBe(404);
    expect(await response.text()).toContain('Page not found');
  });

  it('serves security.txt, robots.txt and the sitemap', async () => {
    const security = await get('/.well-known/security.txt');
    expect(security.status).toBe(200);
    expect(security.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await security.text()).toMatch(/^Contact: https:/m);

    const robots = await get('/robots.txt');
    expect(await robots.text()).toContain(`Sitemap: ${site.url}/sitemap-index.xml`);

    expect((await get('/sitemap-index.xml')).status).toBe(200);
  });

  it('moves plain HTTP to HTTPS', async () => {
    const response = await fetch(`${site.url.replace('https://', 'http://')}/`, {
      redirect: 'manual',
    });
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe(`${site.url}/`);
  });
});
