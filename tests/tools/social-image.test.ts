import { describe, expect, it } from 'vitest';
import { CASE_ORDER } from '../../src/content/cases.ts';
import { cards, folderAsked, traceDigest } from '../../tools/social-image.ts';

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

describe('the digest of a page’s trace', () => {
  const page = (id: string, label: string, more = ''): string =>
    `<svg class="trace-picture trace-picture--strip"><text>strip</text></svg><svg class="trace-picture trace-picture--wide" aria-labelledby="${id}-title" aria-describedby="${id}-words"${more}><title id="${id}-title">Run</title><clipPath id="${id}-frame"><rect x="1"/></clipPath><g clip-path="url(#${id}-frame)"><path d="M0 0H5"/></g><text>${label}</text></svg><svg class="trace-picture--wide"></svg>`;
  const digest = traceDigest(page('a', 'isolate n4'));

  it('changes with a word or a line of the drawing', () => {
    expect(digest).toMatch(/^[0-9a-f]{16}$/);
    expect(traceDigest(page('a', 'cut off n4'))).not.toBe(digest);
    expect(traceDigest(page('a', 'isolate n4').replace('H5', 'H6'))).not.toBe(digest);
  });

  it('does not change with a name the build gives, or with what stands beside the trace', () => {
    expect(traceDigest(page('b', 'isolate n4', ' data-astro-cid-x1y2'))).toBe(digest);
    expect(traceDigest(`<p>before</p>\n${page('a', 'isolate n4')}<p>after</p>`)).toBe(digest);
  });

  it('is of nothing on a page without a trace', () => {
    expect(() => traceDigest('<svg class="trace-picture--strip"></svg>')).toThrow('no wide trace');
  });
});
