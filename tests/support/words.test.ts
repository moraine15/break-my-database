import { describe, expect, it } from 'vitest';
import { wordsOf } from './words.ts';

describe('the words of a piece of HTML', () => {
  const html = 'A <a href="/x">link</a>, and<br>a line';

  it('are the text between its tags, as it stands', () => {
    expect(wordsOf(html)).toBe('A link, anda line');
    expect(wordsOf('no tag')).toBe('no tag');
  });

  it('are joined with what is asked for', () => {
    expect(wordsOf(html, '|')).toBe('A |link|, and|a line');
  });
});
