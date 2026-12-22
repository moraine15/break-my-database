import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CASE_ORDER } from '../../src/content/cases.ts';
import { site } from '../../src/site.config';

describe('files for crawlers and researchers', () => {
  it('security.txt has a contact and an expiry between 60 days and a year away', () => {
    const text = readFileSync('dist/.well-known/security.txt', 'utf8');
    expect(text).toMatch(
      /^Contact: https:\/\/github\.com\/moraine15\/break-my-database\/security\/advisories\/new$/m,
    );
    const days = (Date.parse(/^Expires: (.+)$/m.exec(text)?.[1] ?? '') - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(60);
    expect(days).toBeLessThan(366);
  });

  it('robots.txt allows everything and names the sitemap', () => {
    expect(readFileSync('dist/robots.txt', 'utf8')).toBe(
      `User-agent: *\nAllow: /\n\nSitemap: ${site.url}/sitemap-index.xml\n`,
    );
  });

  it('the sitemap lists the home page, the cases, the colophon, the Lab and the method and nothing else', () => {
    const xml = readFileSync('dist/sitemap-0.xml', 'utf8');
    const addresses = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]).sort();
    expect(addresses).toEqual(
      ['/', '/cases', ...CASE_ORDER.map((bug) => `/cases/${bug}`), '/colophon', '/lab', '/method']
        .map((path) => `${site.url}${path}`)
        .sort(),
    );
  });
});
