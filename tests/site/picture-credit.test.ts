import { describe, expect, expectTypeOf, it } from 'vitest';
import { creditParts, credits } from '../../src/content/credits.ts';
import type { Credit, StampedPicture } from '../../src/content/credits.ts';
import { rendered } from '../support/component.ts';
import { wordsOf } from '../support/words.ts';

const entries: [string, Credit][] = Object.entries(credits);

/** The links of a piece of HTML, as [words, address]. */
const links = (html: string): [string | undefined, string | undefined][] =>
  [...html.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((link) => [link[2], link[1]]);

it(
  'marks the words of a credit line that are in another language',
  { timeout: 60_000 },
  async () => {
    const html = await rendered('/src/components/PictureCredit.astro', { name: 'trainSchedule' });
    expect(
      [...html.matchAll(/<span lang="([^"]+)">([^<]+)<\/span>/g)].map((each) => each.slice(1)),
    ).toEqual([['fr', 'La méthode graphique']]);
  },
);

it('refuses a credit line that does not hold the words it says are foreign', () => {
  const credit: Credit = { ...credits.switchboard, foreign: { words: 'Le standard', lang: 'fr' } };
  expect(() => creditParts(credit)).toThrow('does not name "Le standard"');
});

it('lets a picture be asked for as a stamp only where it has one', () => {
  // The type is checked when the types are; this holds it to the pictures as they are.
  expectTypeOf<StampedPicture>().toEqualTypeOf<'trainSchedule'>();
  const stamped = entries.filter(([, { stamp }]) => stamp !== undefined).map(([name]) => name);
  expect(stamped).toEqual(['trainSchedule']);
});

describe('the credit line of an archive picture', { timeout: 60_000 }, () => {
  it.each(entries)(
    'of %s is printed word for word, with its two links',
    async (name, { credit, source, licence }) => {
      const html = await rendered('/src/components/PictureCredit.astro', { name });
      expect(wordsOf(html)).toBe(credit);
      expect(links(html)).toEqual([
        // A licence without an address of its own is plain words.
        ...(licence.url === null ? [] : [[licence.name, licence.url]]),
        ['Wikimedia Commons', source],
      ]);
    },
  );
});
