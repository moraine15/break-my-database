import type { Micros, NodeId } from '../engine/kernel/units.ts';
import type { Bar, LineKind, Mark, Picture } from './model.ts';
import { called } from './words.ts';

// A picture laid out for drawing: one path for each class of mark, and the words with where they
// go, in the picture's own units. Every coordinate is rounded to one decimal. Three forms share one
// model, in which "along" is time and "across" is the lane or the client:
//
// - wide: time runs to the right; servers, then clients, down the left;
// - tall: time runs downward, for a narrow screen; servers, then clients, across the top;
// - strip: a thin overview of a whole run, to the right: the lanes and the faults only.
//
// Meaning is carried by shape, and by class: a leader is a heavy lane, a follower a light one, a
// candidate dashed; a vote request is a dashed line; a dropped or lost message ends in a cross. An
// operation's own start and its answer are ends wider than its bar; where the window cuts it, it
// ends square at the edge; with no answer yet, it is open at its far end.
//
// Everything is drawn true to time and cut by the frame, the stretch of the axis the window
// covers: a message that runs past the window's edge leaves it on its own slope.

export type Form = 'wide' | 'tall' | 'strip';

export interface Layout {
  readonly form: Form;
  /** How long the time axis is, in the picture's units. */
  readonly length?: number;
  /** Names each lane that ends as leader, at its clear end. Wide form only. */
  readonly roles?: boolean;
  /**
   * `false` leaves out the words beside the fault marks: for a small picture beside words that tell
   * what happened, where the names of faults close together would not fit.
   */
  readonly faultNames?: boolean;
  /** A stretch of time marked on the picture: the window a detailed picture shows. Strip form only. */
  readonly marked?: { readonly from: Micros; readonly to: Micros };
  /**
   * How far along the time axis the page shows of the picture, in its units, where the page cuts it:
   * a fault's name that would pass that place turns back before its mark, and a leader's is left
   * out. The whole of it if not given.
   */
  readonly seen?: number;
  /**
   * The answer that no order explains: whose it is and when it was heard. A line from the end of its
   * bar leads to its words, under the picture. Wide and tall form only.
   */
  readonly wrong?: Answer;
}

export interface Answer {
  readonly client: NodeId;
  readonly at: Micros;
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
  /**
   * 1, or a little less for the one word that may be too long for its room, a tall picture's
   * longest number: drawn smaller from (x, y), never cut, and never under 13px.
   */
  readonly scale: number;
}
/** Every mark of one class, as one path: "M x y L x y M ...". */
export interface Path {
  readonly kind: string;
  readonly d: string;
  /**
   * Cut to the frame: the messages and the operations. Lanes end at the frame, and the fault marks
   * and the crosses are drawn whole, even at an edge.
   */
  readonly clipped: boolean;
}
export interface Drawing {
  readonly width: number;
  readonly height: number;
  /** The stretch of the time axis the window covers, across the whole picture: the paths are cut to it. */
  readonly frame: Box;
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
/** How far an operation's own start or answer reaches past its bar on either side, and how long it is. */
const CAP = 3;
const CAP_LENGTH = 2;
/** How far an operation with no answer is cut back at the middle of its far end. */
const NOTCH = 6;
/** The shortest bar that has room for its ends' shapes: two ends and 2 px between them. */
const SHORTEST = 2 * CAP_LENGTH + 2;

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

// How wide the text face draws each letter in its bold cut at 14px, measured and rounded up: a
// name's room is never thought smaller than what is drawn, in the lighter cut either.
const LETTERS: readonly (readonly [letters: string, width: number])[] = [
  ['ijl|.,:; \u00a0', 3.7],
  ['()', 4.3],
  ['-', 5.4],
  ['frt', 5.9],
  ['1', 7],
  ['csyz', 7.7],
  ['avx', 7.9],
  ['bdehknopqu', 8.5],
  ['g2', 8.8],
  ['03456789', 9.9],
  ['w', 11.3],
];
/** For any other letter: as wide as the widest, an m. */
const WIDEST = 12.9;
const WIDTHS: ReadonlyMap<string, number> = new Map(
  LETTERS.flatMap(([letters, width]) => letters.split('').map((letter) => [letter, width])),
);

/** About how wide a run of the text face is at 14px, and never less. */
function textWidth(said: string): number {
  let width = 0;
  for (const letter of said) {
    width += WIDTHS.get(letter) ?? WIDEST;
  }
  return width;
}
/** About how wide an operation's label is, with room on either side, to write it only where it fits. */
const labelWidth = (said: string): number => said.length * 7.8 + 16;

/**
 * About where a label's words fall: their width as drawn (at their scale), from where their anchor
 * puts them, one line high, the baseline 12 below its top. For checking that labels stay apart.
 */
export function labelBox(label: Label): Box {
  const width = textWidth(label.text) * label.scale;
  const x =
    label.anchor === 'start'
      ? label.x
      : label.anchor === 'end'
        ? label.x - width
        : label.x - width / 2;
  return { x, y: label.y - 12, width, height: LINE };
}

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

/**
 * The outline of an operation's bar from `begin` to `finish` along the time axis, at `across`, as
 * points of (along, across).
 * - Its own start, and its answer, are ends that reach past the bar on either side.
 * - Where the window cuts it (asked before the window, or answered after it), it ends square at
 *   the frame's edge.
 * - With no answer in the trace so far, its far end is open: cut back to a point at its middle.
 * A bar too short for those shapes is drawn plain, so that it claims nothing it cannot show.
 */
function operation(
  begin: number,
  finish: number,
  across: number,
  half: number,
  bar: Bar,
): [number, number][] {
  const top = across - half;
  const bottom = across + half;
  const ownStart = !bar.startsBefore;
  const end = bar.to === null ? 'open' : bar.endsAfter ? 'cut' : 'answer';
  if (finish - begin < SHORTEST) {
    return [
      [begin, top],
      [finish, top],
      [finish, bottom],
      [begin, bottom],
    ];
  }
  const start: [number, number][] = ownStart
    ? [
        [begin, top - CAP],
        [begin + CAP_LENGTH, top - CAP],
        [begin + CAP_LENGTH, top],
      ]
    : [[begin, top]];
  // How far the open end is cut back: less on a short bar.
  const notch = Math.min(NOTCH, finish - begin - (ownStart ? CAP_LENGTH : 0) - 2);
  const far: [number, number][] =
    end === 'answer'
      ? [
          [finish - CAP_LENGTH, top],
          [finish - CAP_LENGTH, top - CAP],
          [finish, top - CAP],
          [finish, bottom + CAP],
          [finish - CAP_LENGTH, bottom + CAP],
          [finish - CAP_LENGTH, bottom],
        ]
      : end === 'open'
        ? [
            [finish, top],
            [finish - notch, across],
            [finish, bottom],
          ]
        : [
            [finish, top],
            [finish, bottom],
          ];
  const back: [number, number][] = ownStart
    ? [
        [begin + CAP_LENGTH, bottom],
        [begin + CAP_LENGTH, bottom + CAP],
        [begin, bottom + CAP],
      ]
    : [[begin, bottom]];
  return [...start, ...far, ...back];
}

/** One picture, laid out in one form. */
export function geometry(picture: Picture, layout: Layout): Drawing {
  const { form, roles = false, faultNames = true, marked, seen = Infinity, wrong } = layout;
  const { from, to, lanes, lines, bars, marks, knownUntil } = picture;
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

  // A fault's name: over the drawing above the lanes, to the right of its mark; or, running
  // downward, in the tick gutter on its own lines under the fault's time, where it costs no width.
  // Where it would pass the picture's far edge, or the end of what is seen of it, it stands on the
  // mark's other side: a fault just put into a live run is at that edge.
  const labels: Label[] = [];
  const room = gutter - 8;
  const far = tall ? end + 16 : width;
  /** One name, or several joined, with its place along the time axis (tall: from its first line). */
  interface Named {
    readonly marks: readonly Mark[];
    readonly lines: readonly string[];
    readonly before: boolean;
    readonly from: number;
    readonly to: number;
  }
  /** The names of these faults beside the first one's mark, or null if there is no room for them. */
  const beside = (all: readonly Mark[], said: string): Named | null => {
    const mark = along(all[0]?.at ?? from);
    const lines = tall ? wrap(said, room) : [said];
    const long = tall ? lines.length * LINE : textWidth(said);
    // Tall: the first line's baseline is 24 below the mark; the last one's, above it, 8.
    const after = mark + (tall ? 24 : 8);
    const end = after + long - (tall ? LINE - 6 : 0);
    const start = mark - 8 - long;
    // With no room before the mark, a name cut by the page says more than none.
    if (end <= Math.min(far, seen) || (start < 0 && end <= far)) {
      return { marks: all, lines, before: false, from: after, to: after + long };
    }
    return start < 0
      ? null
      : {
          marks: all,
          lines,
          before: true,
          from: tall ? start + LINE : start,
          to: tall ? start + LINE + long : mark - 8,
        };
  };
  const joined = (some: readonly Mark[]): string => some.map((mark) => mark.text).join(', ');
  /**
   * As many of these names as have room, the newest ones, and how many more there are: "crash n2,
   * restart n2 and 31 more". Null if not one of them has room.
   */
  const inPart = (all: readonly Mark[]): Named | null => {
    let found: Named | null = null;
    // As many turns as names that fit, and one more: a few dozen in the tallest picture.
    for (let kept = 1; kept < all.length; kept += 1) {
      const more = `${joined(all.slice(-kept))} and ${String(all.length - kept)} more`;
      const next = beside(all, more);
      if (next === null) {
        break;
      }
      found = next;
    }
    return found;
  };
  // Faults whose names would print over each other, or over another's mark, are named together, in
  // time order, from the first one's place: "crash n4, restart n4". One line beside the marks reads
  // as one event in the wide and strip forms, and wraps in the tall form's gutter like any long
  // name; stacked lines would run into the lanes above or below them. Each fault keeps its own mark.
  const meets = (last: Named, next: Named): boolean =>
    next.from < (tall ? last.to : Math.max(last.to, along(last.marks.at(-1)?.at ?? from)) + 8);
  const named: Named[] = [];
  for (const mark of faultNames ? marks : []) {
    let together: readonly Mark[] = [mark];
    let next = beside(together, mark.text);
    // One turn per name before it at most: joined, it may stand elsewhere and meet the one before.
    for (
      let last = named.at(-1);
      last !== undefined && (next === null || meets(last, next));
      last = named.at(-1)
    ) {
      named.pop();
      together = [...last.marks, ...together];
      next = beside(together, joined(together)) ?? (strip ? null : inPart(together));
      if (next === null) {
        break;
      }
    }
    if (next !== null) {
      named.push(next);
    } else if (strip) {
      // A strip of a whole run names its faults while there is room for every name: half of them
      // would say less than the marks do, and the Lab lists them all beside it.
      named.length = 0;
      break;
    }
  }
  for (const { lines, before, from: start, to: finish } of named) {
    if (tall) {
      lines.forEach((line, row) => {
        // A single word wider than the gutter runs on toward the first lane, which it does not
        // reach. There the mark of another fault may start, so that word gets paper behind it: one
        // line high, for the next line's not to cut into it, and ending before a leader's lane.
        const wide = textWidth(line);
        const x = Math.min(size.firstLane - 5, Math.max(room, wide));
        const baseline = start + row * LINE;
        const scale = Math.min(1, Math.floor(((size.firstLane - 5) / wide) * 100) / 100);
        const left = x - wide * scale - 4;
        labels.push({
          ...words(x, baseline, line, 'end'),
          strong: true,
          ground:
            wide > gutter
              ? box(left, baseline - 12, Math.min(x + 4, size.firstLane - 4) - left, LINE)
              : null,
          scale,
        });
      });
    } else {
      const baseline = strip ? 38 : 42;
      labels.push({
        ...words(before ? finish : start, baseline, lines.join(''), before ? 'end' : 'start'),
        strong: true,
        ground: box(start - 4, baseline - 14, finish - start + 8, 18),
        scale: 1,
      });
    }
  }
  for (const { said, across } of roleNames) {
    // Cut in the middle it would say less than the heavy lane does alone.
    if (end + 12 + textWidth(said) > seen) continue;
    labels.push({
      ...words(end + 12, across + 5, said, 'start'),
      strong: false,
      ground: null,
      scale: 1,
    });
  }

  const height = tall
    ? Math.max(far, ...labels.map((label) => label.y + 6))
    : strip
      ? lastLane + 10
      : lastClient + size.opWidth / 2 + 14;

  // The answer no order explains: its words stand under all the rest, beside a line that comes from
  // its bar's own end, as a fault's name stands beside its mark.
  const pointed = ((): { from: [number, number]; to: [number, number] } | null => {
    if (wrong === undefined) return null;
    const bar = bars.find(({ client, to: end }) => client === wrong.client && end === wrong.at);
    if (bar === undefined) throw new Error('the picture holds no answer to mark');
    const across = clientAt(bar.client - servers);
    const place = along(wrong.at);
    const said = `${bar.label}, which no order explains`;
    // In the middle of the bar's end, which is as thick as this line.
    const x = tall ? across : place - CAP_LENGTH / 2;
    const before = tall || x - 8 - textWidth(said) >= 0;
    const lines = tall ? wrap(said, x - 8) : [said];
    lines.forEach((line, row) => {
      labels.push({
        ...words(before ? x - 8 : x + 8, height + 12 + row * LINE, line, before ? 'end' : 'start'),
        strong: true,
        ground: null,
        scale: 1,
      });
    });
    return {
      from: [x, tall ? place : across + size.opWidth / 2 + CAP],
      to: [x, height + lines.length * LINE],
    };
  })();
  const foot = pointed === null ? height : pointed.to[1] + 6;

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

  if (pointed !== null) stroke('mark mark--answer', pointed.from, pointed.to);

  // Only the messages between servers are drawn; a client's request and its answer are its bar.
  const between = strip ? [] : lines.filter((line) => line.from < servers && line.to < servers);
  for (const line of between) {
    const kind = `message message--${line.kind}`;
    const start = laneAt(line.from);
    const target = laneAt(line.to);
    const part = (share: number): number => start + (target - start) * share;
    if (line.trueEndedAt === null) {
      // Still on its way at the newest moment the model knows: from where it was sent toward its
      // target, on the slope of the arrival it was due, as far as that moment, with no end mark.
      // Its arrival, when it comes, continues the same line.
      const due = line.dueAt ?? line.trueSentAt;
      const place = (time: number): number =>
        due === line.trueSentAt
          ? start
          : start + ((target - start) * (time - line.trueSentAt)) / (due - line.trueSentAt);
      const until = Math.min(knownUntil, Math.max(due, line.trueSentAt));
      if (until > line.sentAt) {
        stroke(kind, at(line.sentAt, place(line.sentAt)), at(until, place(until)));
      }
    } else if (line.outcome === 'dropped') {
      const stub = start + Math.sign(target - start) * STUB;
      stroke(kind, at(line.sentAt, start), at(line.sentAt, stub));
      cross(line.sentAt, stub);
    } else {
      // From where it was sent to where it ended, on its true slope, cut where it crosses the
      // frame's edge. Past the edge it carries no mark: nothing happened to it there.
      const across = line.outcome === 'lost' ? part(0.6) : target;
      const sent = line.trueSentAt;
      const ended = line.trueEndedAt;
      const place = (time: number): number =>
        ended === sent ? start : start + ((across - start) * (time - sent)) / (ended - sent);
      stroke(kind, at(line.sentAt, place(line.sentAt)), at(line.endedAt, place(line.endedAt)));
      if (line.outcome === 'lost' && !line.endsAfter) {
        cross(line.endedAt, across);
      }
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
    const begin = along(bar.from);
    const length = Math.max(2, along(bar.to ?? bar.openUntil ?? to) - begin);
    const outline = operation(begin, begin + length, across, size.opWidth / 2, bar);
    const kind = bar.to === null ? 'operation operation--open' : 'operation';
    const list = filled.get(kind) ?? [];
    list.push(
      `M${outline.map(([on, off]) => (tall ? [off, on] : [on, off]).map(text).join(' ')).join('L')}z`,
    );
    filled.set(kind, list);
    if (!tall && round(length) >= labelWidth(bar.label)) {
      operationLabels.push(words(begin + 8, across + 5, bar.label, 'start'));
    }
  }

  const order = [
    'mark',
    'mark mark--answer',
    ...MESSAGE_KINDS.map((kind) => `message message--${kind}`),
    'message message--cross',
    ...LANE_STATES.map((state) => `lane lane--${state}`),
  ];
  const paths: Path[] = [
    ...order.flatMap((kind) => {
      const list = strokes.get(kind);
      const clipped = kind.startsWith('message ') && kind !== 'message message--cross';
      return list === undefined ? [] : [{ kind, d: list.join(''), clipped }];
    }),
    ...['operation', 'operation operation--open'].flatMap((kind) => {
      const list = filled.get(kind);
      return list === undefined ? [] : [{ kind, d: list.join(''), clipped: true }];
    }),
  ];

  // Ticks: the smallest round step whose marks stand far enough apart for their words. Running
  // downward, a tick that would touch a fault's name in the gutter is left out.
  // A window that holds one tenth of a second or none is marked in hundredths.
  const tenth = SECOND / 10;
  const short = Math.floor(to / tenth) - Math.ceil(from / tenth) < 1;
  const step =
    [...(short ? [0.01, 0.02, 0.05] : []), 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50]
      .map((seconds) => seconds * SECOND)
      .find((candidate) => (candidate / (to - from)) * size.length >= size.room) ?? 100 * SECOND;
  const ticks: Words[] = [];
  for (let tick = Math.ceil(from / step) * step; tick <= to; tick += step) {
    const said = `${(tick / SECOND).toFixed(step < tenth ? 2 : 1)}\u00a0s`;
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
      said: called((servers + client) as NodeId, servers),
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

  const frame = tall
    ? box(0, size.start, Math.ceil(width), size.length)
    : box(size.start, 0, size.length, Math.ceil(height));

  return {
    width: Math.ceil(width),
    height: Math.ceil(foot),
    frame,
    ticks,
    names,
    marked: window,
    paths,
    operationLabels,
    labels,
  };
}
