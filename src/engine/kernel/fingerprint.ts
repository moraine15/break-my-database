import { assert } from '../assert.ts';

const OFFSET_BASIS = 0x811c9dc5;
const PRIME = 0x01000193;
const WORD_LIMIT = 4294967296;

export interface Fingerprint {
  /** An unsigned 32-bit number; asserts that it is one. */
  add(word: number): void;
  /** Unsigned 32-bit. */
  value(): number;
  restore(value: number): void;
}

/** 32-bit FNV-1a over the words given, each as four bytes, low byte first. */
export function createFingerprint(): Fingerprint {
  let hash = OFFSET_BASIS;

  return {
    add(word) {
      // Only an unsigned 32-bit number comes back unchanged from `>>> 0`.
      assert(word >>> 0 === word, 'a word is an unsigned 32-bit number');
      // The four bytes, low first. Math.imul reads its arguments as 32 bits, so the signed
      // results in between give the same bits; `>>> 0` makes the last one unsigned.
      let next = Math.imul(hash ^ (word & 0xff), PRIME);
      next = Math.imul(next ^ ((word >>> 8) & 0xff), PRIME);
      next = Math.imul(next ^ ((word >>> 16) & 0xff), PRIME);
      hash = Math.imul(next ^ (word >>> 24), PRIME) >>> 0;
    },
    value() {
      return hash;
    },
    restore(value) {
      assert(
        Number.isInteger(value) && value >= 0 && value < WORD_LIMIT,
        'a fingerprint is an unsigned 32-bit number',
      );
      hash = value;
    },
  };
}
