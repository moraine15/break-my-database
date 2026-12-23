import type { Micros } from '../engine/kernel/units.ts';
import type { Verdict } from '../engine/run.ts';
import type { Form } from '../picture/geometry.ts';
import type { Cut } from '../picture/live-caption.ts';

// The home page's live picture, the parts that need no page: which stretch of the run it shows and
// where its newest moment stands, when the run stops by itself, and what the caption says of the
// checks.

/** How much of a run the first screen's picture shows, still or live: seven tenths of a second. */
export const STRETCH = 700_000;
/** The moment the live run begins at, in events: about a second and a half in, when a server leads. */
export const BEGINS_AT = 1_000;
/** The live run stops by itself this long after the last cut, in the run's time. */
export const AFTER_A_CUT = 10_000_000;
/** With nobody cut off it stops at this moment of the run. */
export const WITH_NO_CUT = 30_000_000;

/** The least part of the time axis the picture draws up to its newest moment. */
export const LEAST_SHARE = 0.1;

export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Where what the visitor sees of the picture ends along time, in the picture's own units, of which
 * it is `size` long: the wide one is cut by the folder's right edge, the tall one by the bottom of
 * the screen.
 */
export function seenTo(
  form: Form,
  size: number,
  picture: Rect,
  seen: { readonly right: number; readonly bottom: number },
): number {
  const [from, across, edge] =
    form === 'tall'
      ? [picture.top, picture.height, seen.bottom]
      : [picture.left, picture.width, seen.right];
  return across <= 0 ? size : Math.min(size, Math.max(0, ((edge - from) / across) * size));
}

/**
 * How far along the picture's time axis the visitor sees, as a share of its length. The picture
 * keeps its size where the page is smaller than it, and is cut. Its newest moment stands where that
 * cut is, so that what happens now is always in front of the visitor and never past an edge.
 *
 * `axis` is where the time axis starts and how long it is, in the picture's own units; `size` is
 * the picture's size in them along time.
 */
export function shareSeen(
  form: Form,
  axis: { readonly start: number; readonly length: number; readonly size: number },
  picture: Rect,
  seen: { readonly right: number; readonly bottom: number },
): number {
  const units = seenTo(form, axis.size, picture, seen);
  return Math.min(1, Math.max(LEAST_SHARE, (units - axis.start) / axis.length));
}

/** The stretch of the run the picture shows, its moment `now` at that share of the time axis. */
export function stretchAt(now: Micros, share: number): { from: Micros; to: Micros } {
  const from = Math.max(0, Math.round(now - STRETCH * share)) as Micros;
  return { from, to: (from + STRETCH) as Micros };
}

/** The moment the run stops by itself. */
export function stopsAt(cuts: readonly Cut[]): number {
  const last = cuts.at(-1);
  return last === undefined ? WITH_NO_CUT : last.at + AFTER_A_CUT;
}

/**
 * What the caption ends with once all five rules and the checker have held, in the terms of the
 * page's own question: the rule "acknowledged write kept" carries the first half.
 */
export const ALL_HELD = 'No acknowledged write lost, and one order explains every answer.';
/** And where one of them did not, which would be a real bug: the second part is a link there. */
export const CHECK_FAILED = ['A check failed in this run: ', 'open it in the Lab', '.'] as const;

/** A verdict of the worker's, and the moment of the run it was given at. */
export interface Checked {
  readonly verdict: Verdict;
  readonly at: Micros;
  readonly events: number;
}

/**
 * What the caption may say of the checks at the run's newest moment; `waiting` until they have
 * spoken of what is to be said. While the run plays that is what the last cut led to, once it is
 * settled: a verdict given since then covers it, and stands until the next one, about a quarter of
 * a second later. That one would pause the run where it failed. While the run rests it is the
 * moment it rests at, cut or no cut.
 */
export function checksSay(
  checked: Checked | null,
  run: { readonly events: number; readonly rests: boolean; readonly settledAt: Micros | null },
): 'waiting' | 'held' | 'failed' | 'undecided' {
  if (checked === null) return 'waiting';
  const { violations, linearizable } = checked.verdict;
  if (violations.length > 0 || linearizable.kind === 'violation') return 'failed';
  const spoken =
    (run.settledAt !== null && checked.at >= run.settledAt) ||
    (run.rests && checked.events === run.events);
  if (!spoken) return 'waiting';
  return linearizable.kind === 'linearizable' ? 'held' : 'undecided';
}
