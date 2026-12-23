import { describe, expect, it } from 'vitest';
import { checkLinearizable } from '../../../src/engine/check/linearizable.ts';
import type { Operation } from '../../../src/engine/clients/history.ts';
import { createRng } from '../../../src/engine/kernel/rng.ts';
import { applyOp, emptyStore } from '../../../src/engine/kv/store.ts';
import type { Result, Store } from '../../../src/engine/kv/store.ts';
import { validHistory, withDrawnRead } from './drawn.ts';

// The checker remembers each pair (operations placed, value) it has searched, and keeps the set of
// operations placed short: only the words of bits from the lowest operation not yet placed to the
// highest placed. Here its answers on long histories of one key with much overlap are held
// against a plain search that remembers the whole set, as text, with the value: they agree, both
// answers come up often, and in most of them the checker makes more attempts than there are
// operations. The set is compared word by word only when two pairs share a hash, and a
// comparison weakened to the window's first word is not caught here, not even with the hash cut
// to 8 bits by hand: these histories never hold two pairs that only the higher words tell apart.

function sameResult(a: Result, b: Result): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** One choice of the plain search: the store before it, what could come next, and what was placed. */
interface Frame {
  readonly store: Store;
  readonly options: readonly number[];
  tried: number;
  placed: number | null;
}

/**
 * The plain answer for a history on one key, by Lowe's search with an exact memory: an operation
 * not placed could come next if it was invoked before the first answer of an answered one not
 * placed (an answer at an instant comes before an invocation at it); one never answered may be
 * placed or not, and its answer is not checked. Without recursion: a stack of choices.
 */
function linearizableByExactSearch(history: readonly Operation[]): boolean {
  const operations = history.filter((one) => one.result !== null || one.op.kind !== 'read');
  const answered = operations.filter((one) => one.result !== null).length;
  const placed = operations.map(() => false);
  const visited = new Set<string>();
  let done = 0;

  const options = (): number[] => {
    let firstAnswer = Infinity;
    for (const [at, one] of operations.entries()) {
      if (!placed[at] && one.completedAt !== null) {
        firstAnswer = Math.min(firstAnswer, one.completedAt);
      }
    }
    return operations.flatMap((one, at) =>
      !placed[at] && one.invokedAt < firstAnswer ? [at] : [],
    );
  };

  if (answered === 0) {
    return true;
  }
  const frames: Frame[] = [{ store: emptyStore(), options: options(), tried: 0, placed: null }];
  // Each turn tries one operation or goes back one choice; far more turns than any history here
  // needs.
  for (let turn = 0; turn < 50_000_000; turn += 1) {
    const frame = frames.at(-1);
    if (frame === undefined) {
      return false;
    }
    if (frame.placed !== null) {
      placed[frame.placed] = false;
      done -= operations[frame.placed]?.result === null ? 0 : 1;
      frame.placed = null;
    }
    const at = frame.options[frame.tried];
    if (at === undefined) {
      frames.pop();
      continue;
    }
    frame.tried += 1;
    const one = operations[at];
    if (one === undefined) {
      throw new Error('an option is an operation');
    }
    const applied = applyOp(frame.store, one.op);
    if (one.result !== null && !sameResult(applied.result, one.result)) {
      continue;
    }
    placed[at] = true;
    done += one.result === null ? 0 : 1;
    frame.placed = at;
    if (done === answered) {
      return true;
    }
    const pair = `${placed.map((yes) => (yes ? '1' : '0')).join('')} ${String(applied.store.x)}`;
    if (visited.has(pair)) {
      continue;
    }
    visited.add(pair);
    frames.push({ store: applied.store, options: options(), tried: 0, placed: null });
  }
  throw new Error('the plain search ran out of turns');
}

describe("the checker's memory of searched pairs", { timeout: 60_000 }, () => {
  it('gives the answer of a search that remembers whole sets, on long histories of one key', () => {
    const rng = createRng({ high: 100, low: 7 }, 'clients');
    const answers = { yes: 0, no: 0 };
    let backtracked = 0;
    let skipped = 0;
    for (let round = 0; round < 200; round += 1) {
      // 100 to 120 operations, each overlapping those up to 6 places either side of it.
      let history = validHistory(rng, rng.between(100, 120), ['x']);
      // None, one or two reads changed: a violation about half the time.
      const changes = rng.below(3);
      for (let change = 0; change < changes; change += 1) {
        history = withDrawnRead(rng, history);
      }
      const answer = checkLinearizable(history);
      // The plain search takes seconds on the few the checker needs that many steps for.
      if (answer.steps > 250_000) {
        skipped += 1;
        continue;
      }
      const expected = linearizableByExactSearch(history);
      answers[expected ? 'yes' : 'no'] += 1;
      expect(answer.kind, `round ${String(round)}`).toBe(expected ? 'linearizable' : 'violation');
      if (answer.steps > history.length) {
        backtracked += 1;
      }
    }
    expect(skipped).toBeLessThanOrEqual(5);
    expect(answers.yes).toBeGreaterThanOrEqual(50);
    expect(answers.no).toBeGreaterThanOrEqual(100);
    // More attempts than operations in most of them: many were refused or taken back.
    expect(backtracked).toBeGreaterThanOrEqual(150);
  });
});
