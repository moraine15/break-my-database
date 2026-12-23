import { describe, expect, it } from 'vitest';
import { casePages } from '../../src/build/cases.ts';
import { recordedRun } from '../../src/build/recorded-run.ts';
import { numbers } from '../../src/build/runs.ts';
import { campaign } from '../../src/content/campaign.ts';
import { tests } from '../../src/content/tests.ts';
import { CASE_ORDER } from '../../src/content/cases.ts';
import { credits } from '../../src/content/credits.ts';
import type { Credit, PictureName } from '../../src/content/credits.ts';
import { site } from '../../src/site.config';
import { pages } from '../support/pages';
import { wordsOf } from '../support/words.ts';

const pick = (html: string, pattern: RegExp): string | undefined => pattern.exec(html)?.[1];

/** Text as a page's source writes it. */
const escaped = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

/** What a piece of a page says: its text, with every run of spaces as one. */
const plain = (html: string): string =>
  wordsOf(html).replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll(/\s+/g, ' ');

describe('every built page', () => {
  it('is one of the pages this site is meant to have', () => {
    expect(pages.map((page) => page.file).sort()).toEqual(
      [
        '404.html',
        'cases.html',
        ...CASE_ORDER.map((bug) => `cases/${bug}.html`),
        'colophon.html',
        'index.html',
        'lab.html',
        'method.html',
      ].sort(),
    );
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
    // And none between a link and the full stop or the bracket that belongs to it.
    expect(html.match(/<\/a>\s+[.,;:)]/g)).toBeNull();
    expect(html.match(/\(\s+<a\s|\s<\/code>\s*<\/a>|<\/code>\s+<\/a>/g)).toBeNull();
  });

  // WCAG 3.1.2: a phrase in another language says which. The checker of the browser tests has no
  // eye for it.
  it('marks the French title of the timetable’s book as French, wherever a page prints it', () => {
    const title = 'La méthode graphique';
    const printed = pages.filter(({ html }) => html.includes(title));
    expect(printed.map(({ file }) => file)).toEqual(
      expect.arrayContaining(['colophon.html', 'method.html']),
    );
    for (const { file, html } of printed) {
      expect(html.split(`<span lang="fr">${title}</span>`), file).toHaveLength(
        html.split(title).length,
      );
    }
  });

  it('gives every page its own title', () => {
    const titles = pages.map((page) => pick(page.html, /<title>([^<]*)<\/title>/));
    expect(new Set(titles).size).toBe(titles.length);
  });

  it.each(pages)('$file ends with the back of the card, which says who made it', ({ html }) => {
    expect(html.match(/<footer[\s>]/g)).toHaveLength(1);
    const foot = /<footer[\s\S]*<\/footer>/.exec(html)?.[0] ?? '';
    for (const words of [
      'Report what breaks',
      'that is a real bug, in the database or in its checks.',
      'Made by Pierce Josse',
      '© 2026 Pierce Josse. Code under the MIT licence.',
    ]) {
      expect(plain(foot)).toContain(words);
    }
    const links = [...foot.matchAll(/<a href="([^"]+)">\s*([^<]*?)\s*<\/a>/g)].map((link) => [
      link[2],
      link[1],
    ]);
    expect(links.slice(0, 4)).toEqual([
      ['piercejosse.my.id', 'https://piercejosse.my.id/'],
      ['github.com/moraine15', 'https://github.com/moraine15'],
      ['Source code of this site', 'https://github.com/moraine15/break-my-database'],
      ['Colophon', '/colophon'],
    ]);
    // Nothing in it speaks up by itself: the Lab has its own live regions.
    expect(foot).not.toMatch(/aria-live|role="(?:status|alert|log)"/);
  });

  // The verdict of a run, in the checker's words or a rule's: no line of it begins with a unit alone.
  it.each(pages)('$file keeps each number of a verdict with its unit', ({ html }) => {
    const verdicts = [
      ...html.matchAll(
        /<(p|blockquote|figcaption)[^>]*(?:class="verdict"|id="said-[\w-]+")[^>]*>([\s\S]*?)<\/\1>/g,
      ),
    ].map((found) => found[2]?.trim() ?? '');
    for (const said of verdicts) {
      expect(said).toMatch(/\d\u00a0s/);
      expect(said).not.toMatch(/\d s\b| = /);
    }
  });

  // docs/found-bugs.md holds a mistake of a check: a failure may be either's.
  it.each(pages)('$file lays a failure to the database or to its checks', ({ html }) => {
    expect(plain(html).match(/bug,? in the database(?! or in its checks)/g)).toBeNull();
  });

  it.each(pages)(
    '$file credits the pictures it shows, each once, beside it or at its foot, and no other',
    ({ html }) => {
      const shown = Object.entries(credits)
        .filter(([, picture]: [string, Credit]) =>
          [...picture.files, ...(picture.stamp === undefined ? [] : [picture.stamp])].some(
            ({ file }) => html.includes(`/pictures/${file}`),
          ),
        )
        .map(([name]) => name);
      const credited = Object.entries(credits)
        .filter(([, { source }]) => html.split(`href="${escaped(source)}"`).length === 2)
        .map(([name]) => name);
      expect(shown).toContain('trainSchedule');
      expect(credited).toEqual(shown);
      // Word for word, with the licence's own link where it has one.
      const said = plain(html);
      for (const name of credited) {
        const { credit, licence }: Credit = credits[name as PictureName];
        expect(said).toContain(credit);
        if (licence.url !== null) expect(html).toContain(`href="${licence.url}"`);
      }
    },
  );
});

describe('the home page', () => {
  it(
    'prints the numbers of this build, and of the two files the tools write',
    { timeout: 120_000 },
    () => {
      const home = pages.find((page) => page.file === 'index.html')?.html ?? '';
      const { events, answered, tests: all, caught, recovery } = numbers();
      const printed = [...home.matchAll(/<p class="figure">\s*<span class="unseen">([^<]*)</g)];
      expect(printed.map(([, figure]) => figure)).toEqual([
        ...[events, answered, campaign.seeds, all, caught].map((value) =>
          value.toLocaleString('en'),
        ),
        (recovery / 1_000_000).toFixed(2),
      ]);
      const { code, build, browser } = tests.sums;
      expect(plain(home)).toContain(
        `tests: ${code.toLocaleString('en')} of the code, ${String(build)} of the built pages and ${String(browser)} in real browsers`,
      );
    },
  );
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

describe('the page of a case', { timeout: 120_000 }, () => {
  it.each(CASE_ORDER)('of "%s" tells its known run, in the words the build fills in', (bug) => {
    const html = pages.find((page) => page.file === `cases/${bug}.html`)?.html ?? '';
    const page = casePages().find((each) => each.bug === bug);
    if (page === undefined) throw new Error(`no case "${bug}"`);
    const { told, said, href, code } = page;
    for (const words of [
      told.title,
      told.lead,
      told.consequence,
      told.caption,
      told.difference,
      told.paper,
      told.catches,
      told.found,
      said,
    ]) {
      // A quotation mark in running text may stand as it is or as its entity.
      expect(html.includes(words) || html.includes(escaped(words)), words).toBe(true);
    }
    expect(html).toContain(`href="${href}"`);
    for (const { href: source } of code) expect(html).toContain(`href="${source}"`);
    expect(html).not.toContain('{{');
  });
});
