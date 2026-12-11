import { describe, expect, it } from 'vitest';
import { createFingerprint } from '../../../src/engine/kernel/fingerprint.ts';

describe('the fingerprint', () => {
  it('starts at the FNV offset basis', () => {
    expect(createFingerprint().value()).toBe(0x811c9dc5);
  });

  it('matches the published FNV-1a value for four bytes', () => {
    const print = createFingerprint();
    print.add(0x626f6f66);
    expect(print.value()).toBe(0x3f5076ef);
  });

  it('depends on the order of what it is given', () => {
    const one = createFingerprint();
    const other = createFingerprint();
    one.add(1);
    one.add(2);
    other.add(2);
    other.add(1);
    expect(one.value()).not.toBe(other.value());
  });

  it('continues from a restored value', () => {
    const print = createFingerprint();
    print.add(7);
    const saved = print.value();
    print.add(8);
    const full = print.value();
    print.restore(saved);
    print.add(8);
    expect(print.value()).toBe(full);
  });

  it('refuses anything but an unsigned 32-bit number', () => {
    for (const bad of [-1, 2 ** 32, 0.5]) {
      expect(() => {
        createFingerprint().add(bad);
      }, String(bad)).toThrow('32-bit');
    }
  });
});
