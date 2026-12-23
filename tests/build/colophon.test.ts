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

/** The items of the list under these words, each as its name and what is said of it. */
function items(caption: string): string[][] {
  const list = /<dl[^>]*>([\s\S]*?)<\/dl>/.exec(html.slice(html.indexOf(caption)))?.[1] ?? '';
  return [...list.matchAll(/<div>([\s\S]*?)<\/div>/g)].map((item) =>
    [...(item[1] ?? '').matchAll(/<d[td][^>]*>([\s\S]*?)<\/d[td]>/g)].map((fact) =>
      read(fact[1] ?? ''),
    ),
  );
}

describe('the colophon', () => {
  it('names every development dependency', () => {
    const { devDependencies } = JSON.parse(readFileSync('package.json', 'utf8')) as {
      devDependencies: object;
    };
    expect(
      items('Development dependencies')
        .map(([name]) => name)
        .sort(),
    ).toEqual(Object.keys(devDependencies).sort());
  });

  it('has every header of vercel.json with its value as it is sent', () => {
    const { headers } = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
      headers: { headers: { key: string; value: string }[] }[];
    };
    // A name sent again by a later rule has one item, with the value of the rule for every address.
    const sent = new Map(
      headers
        .toReversed()
        .flatMap((rule) => rule.headers)
        .map(({ key, value }) => [key, value]),
    );
    const printed = items('Headers sent').map(([name, value]) => [name, value]);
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
