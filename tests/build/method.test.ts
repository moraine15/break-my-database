import { existsSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tests } from '../../src/content/tests.ts';
import { site } from '../../src/site.config';

const html = readFileSync('dist/method.html', 'utf8');
const words = html
  .replaceAll(/<[^>]*>/g, ' ')
  .replaceAll('&nbsp;', ' ')
  .replaceAll(/\s+/g, ' ');

describe('the method page', () => {
  it('links only to files and folders of the repository, each as what it is', () => {
    const prefix = `${site.repository}/`;
    const links = [...html.matchAll(/href="([^"]+)"/g)]
      .map((link) => link[1] ?? '')
      .filter((href) => href.startsWith(prefix));
    expect(links.length).toBeGreaterThan(20);
    for (const link of links) {
      const [, kind, path = ''] = /^(blob|tree)\/main\/(.+)$/.exec(link.slice(prefix.length)) ?? [];
      expect(existsSync(path), link).toBe(true);
      expect(kind, link).toBe(statSync(path).isDirectory() ? 'tree' : 'blob');
    }
  });

  it('prints the counts of the tests, and their sum', () => {
    const counts = [...html.matchAll(/<td[^>]*class="count"[^>]*>\s*([\d,]+)\s*<\/td>/g)].map(
      (cell) => Number(cell[1]?.replaceAll(',', '')),
    );
    const { engine, folders, sums } = tests;
    expect(counts).toEqual([
      engine.kernel,
      engine.raft,
      engine.kv + engine.clients,
      engine.check,
      engine.top,
      engine.bugs,
      engine.search,
      engine.record,
      folders.lint,
      folders.lab + folders.picture,
      folders.build,
      folders.e2e,
      folders.live,
    ]);
    const all = sums.code + sums.build + sums.browser + sums.live;
    expect(words).toContain(`${all.toLocaleString('en')} tests in all`);
  });

  it('leaves no value unfilled', () => {
    expect(html).not.toMatch(/\{\{|undefined|NaN/);
  });
});
