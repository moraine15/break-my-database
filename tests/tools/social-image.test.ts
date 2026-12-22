import { describe, expect, it } from 'vitest';
import { CASE_ORDER } from '../../src/content/cases.ts';
import { cards, folderAsked } from '../../tools/social-image.ts';

describe('the command line of the social images', () => {
  it('draws the site’s own, or one for the repository into a folder that is named', () => {
    expect(folderAsked([])).toBeNull();
    expect(folderAsked(['--repository', '../out'])).toBe('../out');
  });

  it('takes nothing else', () => {
    for (const args of [['--repository'], ['../out'], ['--repository', 'a', 'b'], ['--help']]) {
      expect(folderAsked(args), args.join(' ')).toBeUndefined();
    }
  });
});

describe('the cards', { timeout: 60_000 }, () => {
  it('are the site’s and one for each case, each with a run and one line', () => {
    const all = cards();
    expect(all.map(({ page }) => page)).toEqual(['/', ...CASE_ORDER.map((bug) => `/cases/${bug}`)]);
    expect(all[0]).toMatchObject({
      name: 'break-my-database',
      line: 'A replicated database that runs in your browser, built to be broken.',
      tab: 'Run 9C41-07E2',
    });
    for (const { seed, fingerprint, line } of all) {
      expect(seed).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
      expect(fingerprint).toMatch(/^[0-9a-f]{8}$/);
      expect(line).toMatch(/^[A-Z].+\.$/);
    }
  });
});
