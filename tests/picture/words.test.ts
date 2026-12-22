import { describe, expect, it } from 'vitest';
import { nodeId } from '../../src/engine/kernel/units.ts';
import { called, capital, curly, hundredths, lasting, sentence } from '../../src/picture/words.ts';

describe('how the site writes a time', () => {
  it('cuts a moment to the hundredth that has passed', () => {
    expect(hundredths(0)).toBe('0.00');
    expect(hundredths(9_999)).toBe('0.00');
    expect(hundredths(4_129_999)).toBe('4.12');
    expect(hundredths(120_000_000)).toBe('120.00');
  });

  it('rounds a length of time to the nearest hundredth', () => {
    expect(lasting(204_999)).toBe('0.20');
    expect(lasting(205_000)).toBe('0.21');
    expect(lasting(999_999)).toBe('1.00');
  });
});

describe('how the site writes a name and a sentence', () => {
  it('names a server and gives words a capital', () => {
    expect(called(nodeId(2))).toBe('n3');
    expect(capital('forget the vote')).toBe('Forget the vote');
  });

  it('begins a sentence with a capital, but leaves the name of a server or a client as it is', () => {
    expect(sentence('no server leads right now')).toBe('No server leads right now');
    expect(sentence('n1 is cut off already')).toBe('n1 is cut off already');
    expect(sentence("c3's write of x = 37 was lost")).toBe('c3’s write of x = 37 was lost');
    expect(sentence('no such server')).toBe('No such server');
  });

  it('writes the page’s apostrophes', () => {
    expect(curly("n2's log and c1's read")).toBe('n2’s log and c1’s read');
  });
});
