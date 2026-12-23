import { describe, expect, it } from 'vitest';
import { nodeId } from '../../src/engine/kernel/units.ts';
import {
  called,
  capital,
  curly,
  hundredths,
  lasting,
  moment,
  printed,
  sentence,
} from '../../src/picture/words.ts';

describe('how the site writes a time', () => {
  it('cuts a moment to the hundredth that has passed', () => {
    expect(hundredths(0)).toBe('0.00');
    expect(hundredths(9_999)).toBe('0.00');
    expect(hundredths(4_129_999)).toBe('4.12');
    expect(hundredths(120_000_000)).toBe('120.00');
  });

  it('cuts it finer or coarser where a page asks for that', () => {
    expect(moment(168_318, 4)).toBe('0.1683');
    expect(moment(13_176_778, 3)).toBe('13.176');
    expect(moment(13_176_778, 0)).toBe('13');
    expect(moment(13_176_778)).toBe(hundredths(13_176_778));
  });

  it('rounds a length of time to the nearest hundredth, or finer', () => {
    expect(lasting(1_360, 4)).toBe('0.0014');
    expect(lasting(9_996_000, 0)).toBe('10');
    expect(lasting(204_999)).toBe('0.20');
    expect(lasting(205_000)).toBe('0.21');
    expect(lasting(999_999)).toBe('1.00');
  });
});

describe('how the site writes a name and a sentence', () => {
  it('names a server and gives words a capital', () => {
    expect(called(nodeId(2))).toBe('n3');
    // A client's id comes after the servers'.
    expect([4, 5, 8].map((node) => called(nodeId(node)))).toEqual(['n5', 'c1', 'c4']);
    expect(called(nodeId(3), 3)).toBe('c1');
    expect(capital('forget the vote')).toBe('Forget the vote');
  });

  it('begins a sentence with a capital, but leaves the name of a server or a client as it is', () => {
    expect(sentence('no server leads right now')).toBe('No server leads right now');
    expect(sentence('n1 is cut off already')).toBe('n1 is cut off already');
    expect(sentence("c3's write of x = 37 was lost")).toBe(
      'c3’s write of x\u00a0=\u00a037 was lost',
    );
    expect(sentence('no such server')).toBe('No such server');
  });

  it('keeps a number with its unit, and what is equal with what it is equal to, on one line', () => {
    expect(printed("c1 read x = 12374 at 80.925672 s, after c3's write of x = 14199.")).toBe(
      'c1 read x\u00a0=\u00a012374 at 80.925672\u00a0s, after c3’s write of x\u00a0=\u00a014199.',
    );
    expect(printed('a lease of 100 ms, 2 servers and 3 steps')).toBe(
      'a lease of 100\u00a0ms, 2 servers and 3 steps',
    );
  });

  it('writes the page’s apostrophes', () => {
    expect(curly("n2's log and c1's read")).toBe('n2’s log and c1’s read');
  });
});
