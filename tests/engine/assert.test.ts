import { describe, expect, it } from 'vitest';
import { assert, unreachable } from '../../src/engine/assert.ts';

describe('assert', () => {
  it('lets a true condition pass', () => {
    expect(() => {
      assert(true, 'never shown');
    }).not.toThrow();
  });

  it('stops with its message when the condition is false', () => {
    expect(() => {
      assert(false, 'queue is full');
    }).toThrow(new Error('queue is full'));
  });

  it('names the value that should have been impossible', () => {
    expect(() => unreachable({ kind: 'lost' } as never)).toThrow('unreachable: {"kind":"lost"}');
  });
});
