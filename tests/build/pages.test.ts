import { describe, expect, it } from 'vitest';
import { recordedRun } from '../../src/build/recorded-run.ts';
import { site } from '../../src/site.config';
import { pages } from '../support/pages';

const pick = (html: string, pattern: RegExp): string | undefined => pattern.exec(html)?.[1];

describe('every built page', () => {
  it('is one of the pages this site is meant to have', () => {
    expect(pages.map((page) => page.file).sort()).toEqual([
      '404.html',
      'colophon.html',
      'index.html',
      'lab.html',
    ]);
  });

  it.each(pages)('$file has the required head', ({ file, address, html }) => {
    expect(html).toContain('<html lang="en">');
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    const title = pick(html, /<title>([^<]*)<\/title>/) ?? '';
    expect(title.length).toBeGreaterThan(0);
    expect(title.length).toBeLessThanOrEqual(60);
    const description = pick(html, /<meta name="description" content="([^"]*)">/) ?? '';
    expect(description.length).toBeGreaterThanOrEqual(50);
    expect(description.length).toBeLessThanOrEqual(160);
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    const canonical = pick(html, /<link rel="canonical" href="([^"]*)">/);
    if (file === '404.html') {
      expect(canonical).toBeUndefined();
      expect(html).toContain('<meta name="robots" content="noindex">');
    } else {
      expect(canonical).toBe(`${site.url}${address}`);
      expect(html.includes('<meta name="robots" content="noindex">')).toBe(!site.indexable);
    }
  });

  it.each(pages)('$file keeps a space between running text and a link', ({ html }) => {
    expect(html.match(/[\w:.,;]<a\s/g)).toBeNull();
    expect(html.match(/<\/a>\w/g)).toBeNull();
  });

  it('gives every page its own title', () => {
    const titles = pages.map((page) => pick(page.html, /<title>([^<]*)<\/title>/));
    expect(new Set(titles).size).toBe(titles.length);
  });

  it.each(pages)('$file credits the author', ({ html }) => {
    expect(html).toContain('Made by <a href="https://piercejosse.my.id/">Pierce Josse</a>');
    expect(html).toContain('href="https://github.com/moraine15"');
  });
});

describe('the Lab page', () => {
  it('counts in its verdict the operations the recorded run answered', { timeout: 60_000 }, () => {
    const lab = pages.find((page) => page.file === 'lab.html');
    const checked = pick(
      lab?.html ?? '',
      /<span class="lab-checked">\s*<span class="num">(\d+)<\/span>\s*checked\s*<\/span>/,
    );
    const answered = recordedRun().operations.filter((operation) => operation.result !== null);
    expect(checked).toBe(String(answered.length));
  });
});
