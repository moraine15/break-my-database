import type { Micros } from '../engine/kernel/units.ts';
import type { Drawing, Words } from '../picture/geometry.ts';
import type { Picture } from '../picture/model.ts';
import type { Speed } from './protocol.ts';

// A drawing of the trace on a canvas, for the live Lab: the same paths the still picture's SVG
// draws (a Path2D takes an SVG path's text), in the same order, cut to the same frame, and in the
// same look, which is read from the page's own stylesheet through hidden sample elements that
// carry the SVG's classes. So the canvas and the SVG cannot drift apart.

/** How one class of mark is drawn: its stroke or its fill, as computed from the stylesheet. */
export interface PathLook {
  readonly stroke: string | null;
  readonly fill: string | null;
  readonly width: number;
  readonly dash: readonly number[];
}
export interface WordsLook {
  readonly fill: string;
  /** A canvas font: weight, size and family. */
  readonly font: string;
}
export interface Look {
  /** The look of a path's kind, as its classes give it: "lane lane--leader". */
  path(kind: string): PathLook;
  readonly ticks: WordsLook;
  readonly names: WordsLook;
  readonly label: WordsLook;
  /** A fault's name. */
  readonly strong: WordsLook;
  readonly operationLabel: WordsLook;
  /** The paper under words set over the drawing. */
  readonly ground: string;
  /** The stretch a detailed picture shows, on a strip. */
  readonly window: string;
}

/** As much of a canvas's context as a drawing uses, so that a test can stand in for one. */
type Context = Pick<
  CanvasRenderingContext2D,
  | 'setTransform'
  | 'clearRect'
  | 'save'
  | 'restore'
  | 'beginPath'
  | 'rect'
  | 'clip'
  | 'fillRect'
  | 'setLineDash'
  | 'stroke'
  | 'fill'
  | 'fillText'
  | 'translate'
  | 'scale'
  | 'strokeStyle'
  | 'fillStyle'
  | 'lineWidth'
  | 'font'
  | 'textAlign'
  | 'textBaseline'
>;
export interface CanvasLike {
  width: number;
  height: number;
  /** Its width on the page, in CSS pixels. */
  readonly clientWidth: number;
  getContext(id: '2d'): Context | null;
}

const ALIGN = { start: 'left', middle: 'center', end: 'right' } as const;

function write(context: Context, words: Words, look: WordsLook): void {
  context.fillStyle = look.fill;
  context.font = look.font;
  context.textAlign = ALIGN[words.anchor];
  context.fillText(words.text, words.x, words.y);
}

/**
 * Draws `drawing` on `canvas`, filling the width the page gives the canvas, at the screen's pixel
 * ratio. The canvas takes the drawing's proportions, so a page sizes it by its width alone.
 */
export function drawOn(canvas: CanvasLike, drawing: Drawing, look: Look): void {
  const context = canvas.getContext('2d');
  if (context === null) {
    return;
  }
  const ratio = (globalThis as { devicePixelRatio?: number }).devicePixelRatio ?? 1;
  const shown = canvas.clientWidth > 0 ? canvas.clientWidth : drawing.width;
  const scale = (shown / drawing.width) * ratio;
  const width = Math.round(drawing.width * scale);
  const height = Math.round(drawing.height * scale);
  // Setting a size clears the canvas even when it is the same, so it is set only when it changes.
  if (canvas.width !== width) {
    canvas.width = width;
  }
  if (canvas.height !== height) {
    canvas.height = height;
  }
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, drawing.width, drawing.height);
  context.textBaseline = 'alphabetic';

  for (const tick of drawing.ticks) {
    write(context, tick, look.ticks);
  }
  for (const name of drawing.names) {
    write(context, name, look.names);
  }
  if (drawing.marked !== null) {
    const { x, y, width: across, height: down } = drawing.marked;
    context.fillStyle = look.window;
    context.fillRect(x, y, across, down);
  }

  // The paths in the SVG's order; a run of paths cut to the frame shares one clip, as the SVG's
  // clipped group does.
  let clipped = false;
  for (const path of drawing.paths) {
    if (path.clipped !== clipped) {
      if (path.clipped) {
        const { x, y, width: across, height: down } = drawing.frame;
        context.save();
        context.beginPath();
        context.rect(x, y, across, down);
        context.clip();
      } else {
        context.restore();
      }
      clipped = path.clipped;
    }
    const own = look.path(path.kind);
    const shape = new Path2D(path.d);
    if (own.fill !== null) {
      context.fillStyle = own.fill;
      context.fill(shape);
    }
    if (own.stroke !== null) {
      context.strokeStyle = own.stroke;
      context.lineWidth = own.width;
      context.setLineDash([...own.dash]);
      context.stroke(shape);
    }
  }
  if (clipped) {
    context.restore();
  }
  context.setLineDash([]);

  for (const label of drawing.operationLabels) {
    write(context, label, look.operationLabel);
  }
  for (const label of drawing.labels) {
    if (label.ground !== null) {
      const { x, y, width: across, height: down } = label.ground;
      context.fillStyle = look.ground;
      context.fillRect(x, y, across, down);
    }
  }
  for (const label of drawing.labels) {
    const own = label.strong ? look.strong : look.label;
    if (label.scale === 1) {
      write(context, label, own);
    } else {
      // A word too long for its room, drawn smaller from where it starts, never cut.
      context.save();
      context.translate(label.x, label.y);
      context.scale(label.scale, label.scale);
      write(context, { ...label, x: 0, y: 0 }, own);
      context.restore();
    }
  }
}

/** Where the live picture looks: following the run, or fixed where the visitor put it. */
export type View =
  | { readonly kind: 'following' }
  | { readonly kind: 'fixed'; readonly from: Micros; readonly to: Micros };

const SECOND = 1_000_000;
/** How much time the picture shows while it follows a run, at each speed: about a second of watching, or more. */
const WIDTHS: Record<Speed, number> = {
  fiftieth: 0.5 * SECOND,
  twentieth: 1 * SECOND,
  fifth: 4 * SECOND,
  real: 4 * SECOND,
  full: 10 * SECOND,
};

/**
 * The stretch of time the live picture shows. Following, the newest moment is at its right; a run
 * younger than the width starts at the left and grows into it.
 */
export function windowFor(
  state: { readonly now: Micros; readonly speed: Speed },
  view: View,
): { readonly from: Micros; readonly to: Micros } {
  if (view.kind === 'fixed') {
    return { from: view.from, to: view.to };
  }
  const width = WIDTHS[state.speed];
  const to = Math.max(state.now, width);
  return { from: (to - width) as Micros, to: to as Micros };
}

/**
 * A picture of a running trace, its lanes cut at the newest moment the page knows the run to. The
 * model draws a lane to the window's end; while the run is younger than the window, the part past
 * `knownUntil` has not happened yet.
 */
export function upToNow(picture: Picture): Picture {
  const known = picture.knownUntil;
  return {
    ...picture,
    lanes: picture.lanes.map((lane) => ({
      ...lane,
      spans: lane.spans
        .filter((span) => span.from < known)
        .map((span) => (span.to > known ? { ...span, to: known } : span)),
    })),
  };
}

/** The computed paint of a sample, or null for none. */
function paint(value: string): string | null {
  return value === 'none' || value === '' ? null : value;
}

function lengths(value: string): number[] {
  if (value === 'none' || value === '') {
    return [];
  }
  return value
    .split(/[\s,]+/)
    .map((part) => Number.parseFloat(part))
    .filter((part) => Number.isFinite(part));
}

const SVG = 'http://www.w3.org/2000/svg';

/**
 * The look of the trace as the page's stylesheet gives it, read through samples in a hidden SVG
 * made inside `host`, which must be where the still pictures are, so that the same rules reach
 * them. A path kind's look is read the first time it is asked for, and then kept.
 */
export function readLook(host: Element): Look {
  const sample = document.createElementNS(SVG, 'svg');
  sample.setAttribute('data-ui', '');
  sample.setAttribute('aria-hidden', 'true');
  sample.setAttribute('class', 'lab-sample');
  host.append(sample);

  const make = (tag: string, className: string | null, parent: Element = sample): Element => {
    const element = document.createElementNS(SVG, tag);
    if (className !== null) {
      element.setAttribute('class', className);
    }
    parent.append(element);
    return element;
  };
  const words = (element: Element): WordsLook => {
    const style = getComputedStyle(element);
    return {
      fill: style.fill,
      font: `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
    };
  };

  const kept = new Map<string, PathLook>();
  const look: Look = {
    path(kind) {
      const known = kept.get(kind);
      if (known !== undefined) {
        return known;
      }
      const style = getComputedStyle(make('path', kind));
      const own: PathLook = {
        stroke: paint(style.stroke),
        fill: paint(style.fill),
        width: Number.parseFloat(style.strokeWidth) || 1,
        dash: lengths(style.strokeDasharray),
      };
      kept.set(kind, own);
      return own;
    },
    ticks: words(make('text', null, make('g', 'trace-ticks'))),
    names: words(make('text', null, make('g', 'trace-names'))),
    label: words(make('text', null, make('g', 'trace-labels'))),
    strong: words(make('text', 'mark-label', make('g', 'trace-labels'))),
    operationLabel: words(make('text', 'operation-label')),
    ground: getComputedStyle(make('rect', 'label-ground')).fill,
    window: getComputedStyle(make('rect', 'trace-window')).fill,
  };
  return look;
}
