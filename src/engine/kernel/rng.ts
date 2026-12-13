import { assert } from '../assert.ts';

/** Two unsigned 32-bit halves. */
export interface Seed {
  readonly high: number;
  readonly low: number;
}

/** Each part of the simulator draws from its own stream, so a change in one cannot shift the others. */
export type Stream = 'network' | 'timers' | 'clients' | 'chaos' | 'faults';

export type RngState = readonly [number, number, number, number];

export interface Rng {
  /** 0 to 2^32 - 1. */
  uint32(): number;
  /** 0 to bound - 1, every value equally likely. The bound is 1 to 2^32. */
  below(bound: number): number;
  /** Both ends included. */
  between(low: number, high: number): number;
  /** True `numerator` times in `denominator`. */
  chance(numerator: number, denominator: number): boolean;
  state(): RngState;
  restore(state: RngState): void;
}

// The generator is xoshiro128** by David Blackman and Sebastiano Vigna
// (https://prng.di.unimi.it/, public domain). It is all 32-bit integer
// arithmetic, so every browser and Node compute the same numbers. Every value
// is kept unsigned with `>>> 0`, and every multiplication is a Math.imul.

const TWO_POW_32 = 4294967296;

// The generator repeats after 2^128 - 1 numbers. A jump moves a state 2^64
// numbers ahead in a few steps. Streams start one jump apart, so no run that
// fits in a browser can make one stream reach the start of the next.
const JUMP: readonly number[] = [0x8764000b, 0xf542d2d3, 0x6fa035c3, 0x77f2db5b];
const JUMPS_PER_STREAM: Readonly<Record<Stream, number>> = {
  network: 0,
  timers: 1,
  clients: 2,
  chaos: 3,
  faults: 4,
};

const GOLDEN = 0x9e3779b9;

// Why `below` draws again instead of taking a plain remainder: 2^32 is not a
// multiple of the bound, so `x % bound` would give the low values slightly
// more often. Values at or above the largest multiple of the bound are thrown
// away. Fewer than half are ever thrown away, so 64 draws in a row all
// failing has a chance of under 1 in 2^64: that is a bug, not bad luck.
const MAX_DRAWS = 64;

function isWord(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < TWO_POW_32;
}

function rotl(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

// A finalizer from MurmurHash3. It is a bijection, so it maps exactly one
// input, 0, to 0.
function mix(value: number): number {
  let h = value;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export function createRng(seed: Seed, stream: Stream): Rng {
  assert(isWord(seed.high) && isWord(seed.low), 'a seed is two whole 32-bit numbers');

  // The all-zero state makes the generator give zero for ever. It cannot be
  // reached from a seed: `mix` maps only 0 to 0, so s0 and s1 are both zero for
  // exactly one seed, and for that seed s2 is mix(GOLDEN), which is not zero.
  let s0 = mix((seed.high + GOLDEN) >>> 0);
  let s1 = mix((seed.low + 2 * GOLDEN) >>> 0);
  let s2 = mix(((s0 ^ seed.low) + 3 * GOLDEN) >>> 0);
  let s3 = mix(((s1 ^ seed.high) + 4 * GOLDEN) >>> 0);

  function uint32(): number {
    const result = Math.imul(rotl(Math.imul(s1, 5), 7), 9) >>> 0;
    const t = (s1 << 9) >>> 0;
    s2 = (s2 ^ s0) >>> 0;
    s3 = (s3 ^ s1) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    s0 = (s0 ^ s3) >>> 0;
    s2 = (s2 ^ t) >>> 0;
    s3 = rotl(s3, 11);
    return result;
  }

  function jump(): void {
    let a0 = 0;
    let a1 = 0;
    let a2 = 0;
    let a3 = 0;
    for (const constant of JUMP) {
      for (let bit = 0; bit < 32; bit += 1) {
        if (((constant >>> bit) & 1) === 1) {
          a0 = (a0 ^ s0) >>> 0;
          a1 = (a1 ^ s1) >>> 0;
          a2 = (a2 ^ s2) >>> 0;
          a3 = (a3 ^ s3) >>> 0;
        }
        uint32();
      }
    }
    s0 = a0;
    s1 = a1;
    s2 = a2;
    s3 = a3;
  }

  function below(bound: number): number {
    assert(Number.isInteger(bound) && bound >= 1 && bound <= TWO_POW_32, 'a bound is 1 to 2^32');
    const limit = TWO_POW_32 - (TWO_POW_32 % bound);
    for (let draw = 0; draw < MAX_DRAWS; draw += 1) {
      const value = uint32();
      if (value < limit) {
        return value % bound;
      }
    }
    assert(false, 'no draw under the limit in 64 tries');
  }

  // At most four turns: the stream that starts furthest ahead.
  for (let done = 0; done < JUMPS_PER_STREAM[stream]; done += 1) {
    jump();
  }

  return {
    uint32,
    below,
    between(low, high) {
      assert(
        Number.isInteger(low) && Number.isInteger(high) && low <= high,
        'a range is two whole numbers, low first',
      );
      return low + below(high - low + 1);
    },
    chance(numerator, denominator) {
      assert(
        Number.isInteger(numerator) &&
          Number.isInteger(denominator) &&
          denominator >= 1 &&
          numerator >= 0 &&
          numerator <= denominator,
        'the odds are whole numbers, 0 to the denominator',
      );
      return below(denominator) < numerator;
    },
    state() {
      return [s0, s1, s2, s3];
    },
    restore(state) {
      assert(state.every(isWord), 'a state is four whole 32-bit numbers');
      assert(
        state[0] !== 0 || state[1] !== 0 || state[2] !== 0 || state[3] !== 0,
        'the all-zero state gives zero for ever',
      );
      [s0, s1, s2, s3] = state;
    },
  };
}
