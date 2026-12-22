import { describe, expect, it } from 'vitest';
import { credits } from '../../src/content/credits.ts';
import type { Credit } from '../../src/content/credits.ts';
import { rendered } from '../support/component.ts';
import { wordsOf } from '../support/words.ts';

const entries: [string, Credit][] = Object.entries(credits);

/** The links of a piece of HTML, as [words, address]. */
const links = (html: string): [string | undefined, string | undefined][] =>
  [...html.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((link) => [link[2], link[1]]);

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
