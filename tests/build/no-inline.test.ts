import { describe, expect, it } from 'vitest';
import { inlineCode } from '../support/inline-code';
import { pages } from '../support/pages';

describe('no inline code', () => {
  it.each(pages)('$file has no inline script, style or handler', ({ html }) => {
    expect(inlineCode(html)).toEqual([]);
  });
});
