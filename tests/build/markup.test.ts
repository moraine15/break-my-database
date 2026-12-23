import { describe, expect, it } from 'vitest';
import { elements } from '../support/elements';
import { pages } from '../support/pages';

// Two rules of the HTML standard that a browser forgives, so that no other test would notice.

const OF_A_TABLE = ['table', 'thead', 'tbody', 'tr', 'th', 'td'];

describe('the markup of a built page', () => {
  it.each(pages)('$file writes no role on a table or a part of one', ({ html }) => {
    const roles = elements(html)
      .filter(({ name, attributes }) => OF_A_TABLE.includes(name) && /\srole=/.test(attributes))
      .map(({ name, attributes }) => `<${name}${attributes}>`);
    expect(roles).toEqual([]);
  });

  it.each(pages)('$file has each caption as the first or the last child of its figure', (page) => {
    const captions = elements(page.html).filter(({ name }) => name === 'figcaption');
    const astray = captions
      .filter(
        (caption) =>
          caption.parent?.name !== 'figure' ||
          ![caption.parent.children[0], caption.parent.children.at(-1)].includes(caption),
      )
      .map(({ parent }) => `<${parent?.name ?? ''}${parent?.attributes ?? ''}>`);
    expect(astray).toEqual([]);
  });
});
