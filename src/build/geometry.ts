import type { Micros } from '../engine/kernel/units.ts';
import type { LineKind, Picture } from './picture.ts';

// A picture laid out for drawing: one path for each class of mark, and the words with where they
// go, in the picture's own units. Every coordinate is rounded to one decimal. Three forms share one
// model, in which "along" is time and "across" is the lane or the client:
//
// - wide: time runs to the right; servers, then clients, down the left;
// - tall: time runs downward, for a narrow screen; servers, then clients, across the top;
// - strip: a thin overview of a whole run, to the right: the lanes and the faults only.
//
// Meaning is carried by shape, and by class: a leader is a heavy lane, a follower a light one, a
// candidate dashed; a vote request is a dashed line; a dropped or lost message ends in a cross.

export type Form = 'wide' | 'tall' | 'strip';

export interface Layout {
  readonly form: Form;
  /** How long the time axis is, in the picture's units. */
  readonly length?: number;
  /** Names each lane that ends as leader, at its clear end. Wide form only. */
  readonly roles?: boolean;
  /** A stretch of time marked on the picture: the window a detailed picture shows. Strip form only. */
  readonly marked?: { readonly from: Micros; readonly to: Micros };
}

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface Words {
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly anchor: 'start' | 'middle' | 'end';
}
/** Words set beside or over the drawing: a fault's name (strong) or a role. */
export interface Label extends Words {
  readonly strong: boolean;
  /** A small ground of paper under words set over the drawing, so no line runs through them. */
  readonly ground: Box | null;
}
/** Every mark of one class, as one path: "M x y L x y M ...". */
export interface Path {
  readonly kind: string;
  readonly d: string;
}
export interface Drawing {
  readonly width: number;
  readonly height: number;
  readonly ticks: readonly Words[];
  /** The servers' names, then the clients'. */
  readonly names: readonly Words[];
  /** Behind everything else. */
  readonly marked: Box | null;
  /** In drawing order: fault marks, messages, crosses, lanes over them, then operations. */
  readonly paths: readonly Path[];
  readonly operationLabels: readonly Words[];
  readonly labels: readonly Label[];
}

const SECOND = 1_000_000;
const MESSAGE_KINDS: readonly LineKind[] = [
  'vote-request',
  'vote',
  'entries',
  'entries-result',
  'request',
  'reply',
];
const LANE_STATES = ['follower', 'candidate', 'leader'] as const;
/** Half the width of a cross. */
const CROSS = 4.5;
/** How far a message dropped at sending runs before its cross. */
const STUB = 12;
/** A line of text at 14px, in the tall picture's gutter. */
const LINE = 16;

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
const text = (value: number): string => String(round(value));
const box = (x: number, y: number, width: number, height: number): Box => ({
  x: round(x),
  y: round(y),
  width: round(width),
  height: round(height),
});
const words = (x: number, y: number, said: string, anchor: Words['anchor']): Words => ({
  x: round(x),
  y: round(y),
  text: said,
  anchor,
});

/** About how wide a run of the text face is at 14px. */
const textWidth = (said: string): number => said.length * 7.2;
/** About how wide an operation's label is, with room on either side, to write it only where it fits. */
const labelWidth = (said: string): number => said.length * 7.8 + 16;

/** The words of a fault's name, in lines no wider than `room`; a word wider than that has its own line. */
function wrap(said: string, room: number): string[] {
  const lines: string[] = [];
  for (const word of said.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && textWidth(`${last} ${word}`) <= room) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      lines.push(word);
    }
  }
  return lines;
}

interface Sizes {
  /** Where the time axis starts across the picture's left (wide, strip) or top (tall). */
  readonly start: number;
  /** Where the first lane is, across. */
  readonly firstLane: number;
  readonly laneGap: number;
  /** From the last lane to the first client. */
  readonly clientRoom: number;
  readonly clientGap: number;
  readonly opWidth: number;
  /** The smallest distance between two ticks, for their words to stand apart. */
  readonly room: number;
  readonly length: number;
}

function sizes(form: Form, length: number | undefined): Sizes {
  switch (form) {
    case 'wide':
      return {
        start: 40,
        firstLane: 68,
        laneGap: 40,
        clientRoom: 52,
        clientGap: 30,
        opWidth: 22,
        room: 64,
        length: length ?? 1160,
      };
    case 'tall':
      // The tick gutter is wide enough for a fault's name, wrapped, under its time: the picture is
      // 360 wide whatever its faults are called.
      return {
        start: 40,
        firstLane: 84,
        laneGap: 32,
        clientRoom: 40,
        clientGap: 28,
        opWidth: 16,
        room: 40,
        length: length ?? 980,
      };
    case 'strip':
      // Lanes as close as their names allow, and a tick a second or two apart.
      return {
        start: 32,
        firstLane: 52,
        laneGap: 18,
        clientRoom: 0,
        clientGap: 0,
        opWidth: 0,
        room: 96,
        length: length ?? 780,
      };
  }
}

/** One picture, laid out in one form. */
export function geometry(picture: Picture, layout: Layout): Drawing {
  const { form, roles = false, marked } = layout;
  const { from, to, lanes, lines, bars, marks } = picture;
  const size = sizes(form, layout.length);
  const tall = form === 'tall';
  const strip = form === 'strip';
  const servers = lanes.length;
  const clients = strip ? 0 : Math.max(0, ...bars.map((bar) => bar.client - servers + 1));

  const laneAt = (lane: number): number => size.firstLane + lane * size.laneGap;
  const lastLane = laneAt(servers - 1);
  const clientAt = (client: number): number => lastLane + size.clientRoom + client * size.clientGap;
  const along = (time: number): number => size.start + ((time - from) / (to - from)) * size.length;
  /** A point at a moment and a place across. */
  const at = (time: number, across: number): [number, number] =>
    tall ? [across, along(time)] : [along(time), across];
  const end = size.start + size.length;

  // Each lane that ends as leader is named at its clear end, past the axis.
  const roleNames =
    !roles || form !== 'wide'
      ? []
      : lanes.flatMap((lane, place) => {
          const last = lane.spans.at(-1);
          return last?.state === 'leader'
            ? [{ said: `leader, term ${String(last.term)}`, across: laneAt(place) }]
            : [];
        });
  const roleRoom =
    roleNames.length === 0 ? 0 : 12 + Math.max(...roleNames.map(({ said }) => textWidth(said))) + 8;

  const lastClient = clientAt(Math.max(clients, 1) - 1);
  const width = tall ? lastClient + size.opWidth / 2 + 16 : end + (strip ? 8 : roleRoom);
  const gutter = tall ? size.firstLane - 20 : size.start;

  // A fault's name: over the drawing above the lanes, beside its mark; or, running downward, in the
  // tick gutter on its own lines under the fault's time, where it costs no width.
  const labels: Label[] = [];
  for (const mark of marks) {
    const [x, y] = at(mark.at, 0);
    if (tall) {
      wrap(mark.text, gutter - 8).forEach((line, place) => {
        labels.push({
          ...words(gutter - 8, y + 24 + place * LINE, line, 'end'),
          strong: true,
          ground: null,
        });
      });
    } else {
      const baseline = strip ? 38 : 42;
      labels.push({
        ...words(x + 8, baseline, mark.text, 'start'),
        strong: true,
        ground: box(x + 4, baseline - 14, textWidth(mark.text) + 8, 18),
      });
    }
  }
  for (const { said, across } of roleNames) {
    labels.push({ ...words(end + 12, across + 5, said, 'start'), strong: false, ground: null });
  }

  const height = tall
    ? Math.max(size.start + size.length + 16, ...labels.map((label) => label.y + 6))
    : strip
      ? lastLane + 10
      : lastClient + size.opWidth / 2 + 14;

  // The paths, one per class, filled in drawing order.
  const strokes = new Map<string, string[]>();
  const stroke = (kind: string, a: [number, number], b: [number, number]): void => {
    const list = strokes.get(kind) ?? [];
    list.push(`M${text(a[0])} ${text(a[1])}L${text(b[0])} ${text(b[1])}`);
    strokes.set(kind, list);
  };
  const cross = (time: number, across: number): void => {
    const [x, y] = at(time, across);
    stroke('message message--cross', [x - CROSS, y - CROSS], [x + CROSS, y + CROSS]);
    stroke('message message--cross', [x - CROSS, y + CROSS], [x + CROSS, y - CROSS]);
  };

  for (const mark of marks) {
    const [x, y] = at(mark.at, 0);
    if (tall) {
      stroke('mark', [gutter, y], [width, y]);
    } else {
      stroke('mark', [x, 24], [x, height]);
    }
  }

  // Only the messages between servers are drawn; a client's request and its answer are its bar.
  const between = strip ? [] : lines.filter((line) => line.from < servers && line.to < servers);
  for (const line of between) {
    const kind = `message message--${line.kind}`;
    const start = laneAt(line.from);
    const target = laneAt(line.to);
    const part = (share: number): number => start + (target - start) * share;
    // A line that goes on past the window's edge runs to that edge, half way across, with no mark
    // at the edge: nothing happened to it there.
    const begin = at(line.sentAt, line.startsBefore ? part(0.5) : start);
    if (line.endsAfter) {
      stroke(kind, begin, at(line.endedAt, part(0.5)));
    } else if (line.outcome === 'dropped') {
      const stub = start + Math.sign(target - start) * STUB;
      stroke(kind, begin, at(line.sentAt, stub));
      cross(line.sentAt, stub);
    } else if (line.outcome === 'lost') {
      stroke(kind, begin, at(line.endedAt, part(0.6)));
      cross(line.endedAt, part(0.6));
    } else {
      stroke(kind, begin, at(line.endedAt, target));
    }
  }

  lanes.forEach((lane, place) => {
    for (const span of lane.spans) {
      if (span.state !== 'crashed') {
        stroke(
          `lane lane--${span.state}`,
          at(span.from, laneAt(place)),
          at(span.to, laneAt(place)),
        );
      }
    }
  });

  const filled = new Map<string, string[]>();
  const operationLabels: Words[] = [];
  for (const bar of strip ? [] : bars) {
    const across = clientAt(bar.client - servers);
    const [x1, y1] = at(bar.from, across);
    const [x2, y2] = at(bar.to ?? to, across);
    const half = size.opWidth / 2;
    const shape = tall
      ? box(x1 - half, y1, size.opWidth, Math.max(2, y2 - y1))
      : box(x1, y1 - half, Math.max(2, x2 - x1), size.opWidth);
    const kind = bar.to === null ? 'operation operation--open' : 'operation';
    const list = filled.get(kind) ?? [];
    list.push(
      `M${text(shape.x)} ${text(shape.y)}h${text(shape.width)}v${text(shape.height)}h${text(-shape.width)}z`,
    );
    filled.set(kind, list);
    if (!tall && shape.width >= labelWidth(bar.label)) {
      operationLabels.push(words(x1 + 8, y1 + 5, bar.label, 'start'));
    }
  }

  const order = [
    'mark',
    ...MESSAGE_KINDS.map((kind) => `message message--${kind}`),
    'message message--cross',
    ...LANE_STATES.map((state) => `lane lane--${state}`),
  ];
  const paths: Path[] = [
    ...order.flatMap((kind) => {
      const list = strokes.get(kind);
      return list === undefined ? [] : [{ kind, d: list.join('') }];
    }),
    ...['operation', 'operation operation--open'].flatMap((kind) => {
      const list = filled.get(kind);
      return list === undefined ? [] : [{ kind, d: list.join('') }];
    }),
  ];

  // Ticks: the smallest round step whose marks stand far enough apart for their words. Running
  // downward, a tick that would touch a fault's name in the gutter is left out.
  const step =
    [0.1, 0.2, 0.5, 1, 2, 5]
      .map((seconds) => seconds * SECOND)
      .find((candidate) => (candidate / (to - from)) * size.length >= size.room) ?? 10 * SECOND;
  const ticks: Words[] = [];
  for (let tick = Math.ceil(from / step) * step; tick <= to; tick += step) {
    const said = `${(tick / SECOND).toFixed(1)}\u00a0s`;
    const place = along(tick);
    if (tall) {
      const baseline = place + 5;
      const clear = labels.every((label) => Math.abs(label.y - baseline) >= LINE);
      if (clear) {
        ticks.push(words(gutter - 8, baseline, said, 'end'));
      }
    } else {
      ticks.push(words(place, 14, said, place > width - 24 ? 'end' : 'middle'));
    }
  }

  const names: Words[] = [
    ...lanes.map((lane, place) => ({ said: lane.name, across: laneAt(place) })),
    ...Array.from({ length: clients }, (_, client) => ({
      said: `c${String(client + 1)}`,
      across: clientAt(client),
    })),
  ].map(({ said, across }) =>
    tall ? words(across, 16, said, 'middle') : words(0, across + 5, said, 'start'),
  );

  const window =
    strip && marked !== undefined
      ? box(
          along(Math.max(marked.from, from)),
          laneAt(0) - 8,
          along(Math.min(marked.to, to)) - along(Math.max(marked.from, from)),
          lastLane - laneAt(0) + 16,
        )
      : null;

  return {
    width: Math.ceil(width),
    height: Math.ceil(height),
    ticks,
    names,
    marked: window,
    paths,
    operationLabels,
    labels,
  };
}
