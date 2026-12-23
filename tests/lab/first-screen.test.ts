import { describe, expect, it } from 'vitest';
import type { Verdict } from '../../src/engine/run.ts';
import { micros, nodeId } from '../../src/engine/kernel/units.ts';
import {
  AFTER_A_CUT,
  checksSay,
  LEAST_SHARE,
  seenTo,
  shareSeen,
  stopsAt,
  stretchAt,
  STRETCH,
  WITH_NO_CUT,
} from '../../src/lab/first-screen.ts';

describe("where the live picture's newest moment stands", () => {
  // A wide picture of 1,200 units drawn at 1,200 px, its time axis from 40 for 1,000.
  const axis = { start: 40, length: 1_000, size: 1_200 };
  const wide = { left: 100, top: 600, width: 1_200, height: 400 };

  it('is the right end of a wide picture seen whole', () => {
    expect(shareSeen('wide', axis, wide, { right: 1_300, bottom: 700 })).toBe(1);
    // The names past the axis are cut, the axis is not.
    expect(shareSeen('wide', axis, wide, { right: 1_140, bottom: 700 })).toBe(1);
  });

  it('is where the folder’s edge cuts a wide picture, at any scale', () => {
    expect(shareSeen('wide', axis, wide, { right: 640, bottom: 700 })).toBe(0.5);
    const doubled = { ...wide, width: 2_400 };
    expect(shareSeen('wide', axis, doubled, { right: 1_180, bottom: 700 })).toBe(0.5);
  });

  it('is where the bottom of the screen cuts a tall picture, and no less than a tenth in', () => {
    const tall = { left: 16, top: 600, width: 360, height: 1_200 };
    expect(shareSeen('tall', axis, tall, { right: 376, bottom: 840 })).toBeCloseTo(0.2);
    expect(shareSeen('tall', axis, tall, { right: 376, bottom: 1_800 })).toBe(1);
    expect(shareSeen('tall', axis, tall, { right: 376, bottom: 610 })).toBe(LEAST_SHARE);
    // Scrolled up past the top of the screen, its end in view.
    expect(shareSeen('tall', axis, { ...tall, top: -500 }, { right: 376, bottom: 840 })).toBe(1);
  });

  it('is the end of a picture with no size yet', () => {
    expect(shareSeen('wide', axis, { ...wide, width: 0 }, { right: 0, bottom: 0 })).toBe(1);
  });

  it('ends what is seen where the picture is cut, or with the picture', () => {
    const tall = { left: 16, top: 600, width: 360, height: 1_200 };
    expect(seenTo('wide', 1_200, wide, { right: 1_400, bottom: 0 })).toBe(1_200);
    expect(seenTo('wide', 1_200, wide, { right: 640, bottom: 0 })).toBe(540);
    expect(seenTo('wide', 1_200, { ...wide, width: 2_400 }, { right: 1_180, bottom: 0 })).toBe(540);
    expect(seenTo('tall', 1_200, tall, { right: 0, bottom: 840 })).toBe(240);
    expect(seenTo('tall', 1_200, tall, { right: 0, bottom: 500 })).toBe(0);
    expect(seenTo('wide', 1_200, { ...wide, width: 0 }, { right: 0, bottom: 0 })).toBe(1_200);
  });

  it('gives a stretch of seven tenths of a second around it, never before the run', () => {
    expect(stretchAt(micros(2_000_000), 1)).toEqual({ from: 1_300_000, to: 2_000_000 });
    expect(stretchAt(micros(2_000_000), 0.5)).toEqual({ from: 1_650_000, to: 2_350_000 });
    expect(stretchAt(micros(100_000), 1)).toEqual({ from: 0, to: STRETCH });
  });
});

describe('when the live run stops by itself', () => {
  it('is 30 s in with nobody cut off, and 10 s after the last cut', () => {
    expect(stopsAt([])).toBe(WITH_NO_CUT);
    const cuts = [
      { node: nodeId(1), at: micros(2_000_000) },
      { node: nodeId(2), at: micros(29_000_000) },
    ];
    expect(stopsAt(cuts)).toBe(29_000_000 + AFTER_A_CUT);
  });
});

describe('what the caption may say of the checks', () => {
  const given = (kind: Verdict['linearizable']['kind'], broken = false): Verdict => ({
    violations: broken
      ? [{ invariant: 'log-matching', at: micros(1_900_000), detail: 'n1 and n2 differ' }]
      : [],
    linearizable: { kind } as Verdict['linearizable'],
    explanation: null,
  });
  const at = (verdict: Verdict, time = 2_000_000, events = 1_500) => ({
    verdict,
    at: micros(time),
    events,
  });
  const plays = { events: 1_600, rests: false, settledAt: null };
  const settled = { ...plays, settledAt: micros(2_000_000) };
  const rests = { ...plays, events: 1_500, rests: true };
  const good = given('linearizable');

  it('is nothing before the first verdict', () => {
    for (const run of [plays, settled, rests]) expect(checksSay(null, run)).toBe('waiting');
  });

  it('is, while the run plays, that they held once what a cut led to is settled and checked', () => {
    expect(checksSay(at(good), plays)).toBe('waiting');
    expect(checksSay(at(good, 1_999_999), settled)).toBe('waiting');
    expect(checksSay(at(good), settled)).toBe('held');
  });

  it('is, where the run rests, about the very moment it rests at, cut or no cut', () => {
    expect(checksSay(at(good), rests)).toBe('held');
    expect(checksSay(at(good), { ...rests, events: 1_501 })).toBe('waiting');
  });

  it('is no word that they held where the checker did not decide', () => {
    expect(checksSay(at(given('undecided')), settled)).toBe('undecided');
    expect(checksSay(at(given('undecided')), rests)).toBe('undecided');
  });

  it('is at once that one failed: a broken rule, or answers no order explains', () => {
    for (const run of [plays, settled, rests]) {
      expect(checksSay(at(given('violation')), run)).toBe('failed');
      expect(checksSay(at(given('linearizable', true)), run)).toBe('failed');
      expect(checksSay(at(given('undecided', true)), run)).toBe('failed');
    }
  });
});
