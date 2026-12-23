import type { Micros } from '../engine/kernel/units.ts';
import type { Form } from '../picture/geometry.ts';
import type { Cut } from '../picture/live-caption.ts';

// The home page's live picture, the parts that need no page: which stretch of the run it shows and
// where its newest moment stands, and when the run stops by itself.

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
