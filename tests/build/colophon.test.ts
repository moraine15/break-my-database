import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { credits } from '../../src/content/credits.ts';
import type { Credit } from '../../src/content/credits.ts';
import { site } from '../../src/site.config';
import { wordsOf } from '../support/words.ts';

const html = readFileSync('dist/colophon.html', 'utf8');

/** The words of a piece of the page as a reader gets them. */
const read = (piece: string): string =>
  wordsOf(piece)
    .replaceAll('&#39;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
    .replaceAll(/\s+/g, ' ')
    .trim();
const words = read(html);

/** The rows of the table with this caption, each as the words of its cells. */
function rows(caption: string): string[][] {
  const table = html
    .split('<table')
    .find((piece) => /<caption[^>]*>([\s\S]*?)<\/caption>/.exec(piece)?.[1]?.includes(caption));
  const body = /<tbody[^>]*>([\s\S]*?)<\/tbody>/.exec(table ?? '')?.[1] ?? '';
  return [...body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...(row[1] ?? '').matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((cell) =>
      read(cell[1] ?? ''),
    ),
  );
}

describe('the colophon', () => {
  it('names every development dependency', () => {
    const { devDependencies } = JSON.parse(readFileSync('package.json', 'utf8')) as {
      devDependencies: object;
    };
    expect(
      rows('Development dependencies')
        .map(([name]) => name)
        .sort(),
    ).toEqual(Object.keys(devDependencies).sort());
  });

  it('has every header of vercel.json with its value as it is sent', () => {
    const { headers } = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
      headers: { headers: { key: string; value: string }[] }[];
    };
    // A name sent again by a later rule has one row, with the value of the rule for every address.
    const sent = new Map(
      headers
        .toReversed()
        .flatMap((rule) => rule.headers)
        .map(({ key, value }) => [key, value]),
    );
    const printed = rows('Headers sent').map(([name, value]) => [name, value]);
    expect(printed).toHaveLength(sent.size);
    expect(new Map(printed as [string, string][])).toEqual(sent);
    expect(words).toContain('The social preview images are the exception.');
  });

  it('credits every picture, with its two links', () => {
    for (const { credit, source, licence } of Object.values<Credit>(credits)) {
      expect(words).toContain(credit);
      expect(html).toContain(`href="${source}"`);
      if (licence.url !== null) expect(html).toContain(`href="${licence.url}"`);
    }
  });

  it('gives the notice of each typeface as its licence has it, and links to the text', () => {
    expect(html).toContain('href="https://openfontlicense.org"');
    for (const [family, name] of [
      ['@fontsource/besley', 'besley'],
      ['@fontsource-variable/libre-franklin', 'libre-franklin'],
    ] as const) {
      const licence = readFileSync(`node_modules/${family}/LICENSE`, 'utf8');
      // The file the site serves is the package's own.
      expect(readFileSync(`dist/fonts/${name}-ofl.txt`, 'utf8')).toBe(
        licence.replaceAll('\r\n', '\n'),
      );
      expect(html).toContain(`href="/fonts/${name}-ofl.txt"`);
      const notice = /^(Copyright \d+ The .+? Project Authors) \(https:\/\/([^)]+)\)/.exec(licence);
      expect(words).toContain(`${notice?.[1] ?? 'no notice'} (${notice?.[2] ?? ''})`);
      expect(html).toContain(`href="https://${notice?.[2] ?? ''}"`);
    }
  });

  it('names the author and the private way to report a security problem', () => {
    expect(html).toContain(`href="${site.repository}/security/advisories/new"`);
    expect(words).toContain('made by Pierce Josse, who is moraine15 on GitHub');
  });
});
