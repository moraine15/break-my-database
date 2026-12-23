import { existsSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tests } from '../../src/content/tests.ts';
import { LEASE, PROMISE } from '../../src/engine/raft/step.ts';
import { site } from '../../src/site.config';
import { wordsOf } from '../support/words.ts';

const html = readFileSync('dist/method.html', 'utf8');
const words = wordsOf(html, ' ').replaceAll('&nbsp;', ' ').replaceAll(/\s+/g, ' ');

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
    const counts = [
      ...html.matchAll(
        /<dd class="count">\s*([\d,]+)\s*<span class="unseen">\s*tests?\s*<\/span>\s*<\/dd>/g,
      ),
    ].map((cell) => Number(cell[1]?.replaceAll(',', '')));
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
    const listed = counts.reduce((sum, count) => sum + count, 0);
    // The items and the folders they leave out are all there is: the reader can add them up.
    expect(all - listed).toBe(
      folders.config + folders.repo + folders.site + folders.support + folders.tools,
    );
    expect(words).toContain(
      `${all.toLocaleString('en')} tests in all, ${(all - listed).toLocaleString('en')} of them in folders that the list leaves out`,
    );
  });

  it('says how the trace is turned on a narrow screen before it compares the two drawings', () => {
    const turned = words.indexOf('On a narrow screen the trace is turned');
    expect(turned).toBeGreaterThan(0);
    expect(turned).toBeLessThan(
      words.indexOf('The trace has servers where the graph has stations'),
    );
    // True of the wide drawing only.
    expect(words).not.toContain('Below the servers');
  });

  it('says what “Trust the clock” needs, and keeps the slow leader to its known run', () => {
    expect(words).toContain(
      `The clocks have to drift so far apart that the leader’s lease, ${String(LEASE / 1_000)} ms, outlasts the others’ promise, ${String(PROMISE / 1_000)} ms, and a new leader has to be elected while that lease still runs. In the known run the leader’s clock slows down and the leader is cut off.`,
    );
  });

  it('leaves no value unfilled', () => {
    expect(html).not.toMatch(/\{\{|undefined|NaN/);
  });
});
