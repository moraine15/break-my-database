import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXPECTED_CSP, EXPECTED_HEADERS, parseCsp } from '../support/expected-headers';

interface Rule {
  source: string;
  headers: { key: string; value: string }[];
}

const config = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
  cleanUrls: boolean;
  trailingSlash: boolean;
  headers: Rule[];
};

function headersFor(source: string): Record<string, string> {
  const rule = config.headers.find((candidate) => candidate.source === source);
  return Object.fromEntries(
    (rule?.headers ?? []).map(({ key, value }) => [key.toLowerCase(), value]),
  );
}

describe('vercel.json', () => {
  it('sets every security header on every address', () => {
    const all = headersFor('/(.*)');
    for (const [name, value] of Object.entries(EXPECTED_HEADERS)) {
      expect(all[name], name).toBe(value);
    }
  });

  it('sets exactly the expected content policy', () => {
    expect(parseCsp(headersFor('/(.*)')['content-security-policy'] ?? '')).toEqual(EXPECTED_CSP);
  });

  // The Lab's worker is made through one named policy; every other script address stays refused.
  it('allows the one lab-worker policy and still requires it for every script', () => {
    const policy = parseCsp(headersFor('/(.*)')['content-security-policy'] ?? '');
    expect(policy['trusted-types']).toBe('lab-worker');
    expect(policy['require-trusted-types-for']).toBe("'script'");
  });

  // A further rule could quietly replace a header for some addresses, so a
  // new one has to be named here first. Where two rules match, the later one's value is sent, so
  // the rule for every address stands first.
  it('has one rule for every address, two for some files, and no other', () => {
    expect(config.headers.map((rule) => rule.source)).toEqual([
      '/(.*)',
      '/_astro/(.*)',
      '/social/(.*)',
    ]);
    expect(Object.keys(headersFor('/_astro/(.*)'))).toEqual(['cache-control']);
  });

  it('lets other sites show the social images, and changes nothing else for them', () => {
    expect(headersFor('/social/(.*)')).toEqual({ 'cross-origin-resource-policy': 'cross-origin' });
  });

  it('caches fingerprinted files for a year', () => {
    expect(headersFor('/_astro/(.*)')['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('serves one form of each address', () => {
    expect(config.cleanUrls).toBe(true);
    expect(config.trailingSlash).toBe(false);
  });
});

describe('parseCsp', () => {
  it('reads directives with and without values', () => {
    expect(parseCsp("default-src 'none'; upgrade-insecure-requests; img-src 'self' data:")).toEqual(
      {
        'default-src': "'none'",
        'upgrade-insecure-requests': '',
        'img-src': "'self' data:",
      },
    );
  });
});
