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
      assert(
        Number.isInteger(word) && word >= 0 && word < WORD_LIMIT,
        'a word is an unsigned 32-bit number',
      );
      let rest = word;
      for (let byte = 0; byte < 4; byte += 1) {
        // Math.imul gives a signed result; `>>> 0` brings it back to unsigned.
        hash = Math.imul(hash ^ (rest & 0xff), PRIME) >>> 0;
        rest >>>= 8;
      }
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
