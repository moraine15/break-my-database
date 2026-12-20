import { describe, expect, it } from 'vitest';
import { geometry } from '../../src/picture/geometry.ts';
import type { Drawing, Label } from '../../src/picture/geometry.ts';
import { picture } from '../../src/picture/model.ts';
import type { Fault } from '../../src/engine/kernel/faults.ts';
import { micros, nodeId } from '../../src/engine/kernel/units.ts';
import type { Message } from '../../src/engine/raft/messages.ts';
import { index, term } from '../../src/engine/raft/types.ts';
import type { Role } from '../../src/engine/raft/types.ts';
import type { TraceEvent } from '../../src/engine/record/trace.ts';
import { SERVERS } from '../../src/engine/run.ts';

const at = micros;
const n = nodeId;

const entries: Message = {
  kind: 'append-entries',
  term: term(1),
  prevLogIndex: index(0),
  prevLogTerm: term(0),
  entries: [{ term: term(1), command: { kind: 'noop' } }],
  leaderCommit: index(0),
};
const voteRequest: Message = {
  kind: 'request-vote',
  term: term(1),
  lastLogIndex: index(0),
  lastLogTerm: term(0),
};
const vote: Message = { kind: 'vote', term: term(1), granted: true };

const role = (time: number, node: number, as: Role, inTerm: number): TraceEvent => ({
  kind: 'role',
  at: at(time),
  node: n(node),
  role: as,
  term: term(inTerm),
});
const sent = (
  time: number,
  id: number,
  from: number,
  to: number,
  message: Message,
  arrival: number,
) =>
  ({
    kind: 'sent',
    at: at(time),
    id,
    from: n(from),
    to: n(to),
    message,
    arrivals: [at(arrival)],
  }) satisfies TraceEvent;
const delivered = (time: number, id: number, from: number, to: number, message: Message) =>
  ({ kind: 'delivered', at: at(time), id, from: n(from), to: n(to), message }) satisfies TraceEvent;
const lost = (time: number, id: number, from: number, to: number) =>
  ({
    kind: 'lost',
    at: at(time),
    id,
    from: n(from),
    to: n(to),
    message: entries,
    why: 'server-down',
    held: false,
  }) satisfies TraceEvent;
const fault = (time: number, what: Fault): TraceEvent => ({
  kind: 'fault',
  at: at(time),
  fault: what,
  applied: true,
});
const asked = (time: number, client: number, number: number): TraceEvent => ({
  kind: 'invoked',
  at: at(time),
  client: n(client),
  number,
  op: { kind: 'write', key: 'x', value: number },
});

const booted: TraceEvent[] = [0, 1, 2, 3, 4].map((node) => role(0, node, 'follower', 0));
/** n3 stands, is elected and leads term 1; a vote request and a vote go between n3 and n4. */
const elected: TraceEvent[] = [
  ...booted,
  role(100, 2, 'candidate', 1),
  sent(100, 1, 2, 3, voteRequest, 130),
  delivered(130, 1, 2, 3, voteRequest),
  sent(130, 2, 3, 2, vote, 160),
  delivered(160, 2, 3, 2, vote),
  role(160, 2, 'leader', 1),
  sent(200, 3, 2, 0, entries, 230),
  delivered(230, 3, 2, 0, entries),
  { kind: 'dropped', at: at(300), id: 4, from: n(2), to: n(1), message: entries, why: 'link-cut' },
];
/** Each of the four clients asks once. */
const clients: TraceEvent[] = [5, 6, 7, 8].map((client) => asked(150 + client, client, 1));

const drawn = (trace: readonly TraceEvent[], from: number, to: number) =>
  picture(trace, SERVERS, { from: at(from), to: at(to), heartbeats: true });

const kinds = (drawing: Drawing): string[] => drawing.paths.map((path) => path.kind);
const path = (drawing: Drawing, kind: string): string =>
  drawing.paths.find((one) => one.kind === kind)?.d ?? '';
/** The number of separate strokes in a path. */
const strokes = (d: string): number => d.match(/M/g)?.length ?? 0;
/** The points of each separate shape in a path of moves and lines. */
const points = (d: string): [number, number][][] =>
  d
    .split('M')
    .slice(1)
    .map((shape) =>
      [...`M${shape}`.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((point): [number, number] => [
        Number(point[1]),
        Number(point[2]),
      ]),
    );
/** Every x of every point of every path. */
const xs = (drawing: Drawing): number[] =>
  drawing.paths.flatMap((one) =>
    [...one.d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((point) => Number(point[1])),
  );

describe('the geometry of a picture', () => {
  it('draws one path for each class of mark', () => {
    const drawing = geometry(drawn([...elected, ...clients], 0, 1_000), { form: 'wide' });
    expect(kinds(drawing)).toEqual([
      'message message--vote-request',
      'message message--vote',
      'message message--entries',
      'message message--cross',
      'lane lane--follower',
      'lane lane--candidate',
      'lane lane--leader',
      'operation operation--open',
    ]);
    expect(strokes(path(drawing, 'lane lane--follower'))).toBe(5);
  });

  it('rounds every coordinate to one decimal', () => {
    const drawing = geometry(drawn([...elected, ...clients], 0, 1_003), { form: 'tall' });
    const numbers = [
      ...drawing.paths.flatMap((one) => one.d.match(/-?[\d.]+/g) ?? []),
      ...[...drawing.ticks, ...drawing.names, ...drawing.labels].flatMap((words) => [
        String(words.x),
        String(words.y),
      ]),
    ];
    expect(numbers.length).toBeGreaterThan(20);
    for (const number of numbers) {
      expect(number).toMatch(/^-?\d+(\.\d)?$/);
    }
  });

  it('puts no end mark at the edge where a line runs on past the window', () => {
    const trace = [...booted, sent(800, 1, 0, 1, entries, 1_500), lost(1_500, 1, 0, 1)];
    const clamped = geometry(drawn(trace, 100, 1_000), { form: 'wide' });
    expect(kinds(clamped)).not.toContain('message message--cross');
    expect(strokes(path(clamped, 'message message--entries'))).toBe(1);
    // The same line inside a longer window ends where it was lost, in a cross of two strokes.
    const whole = geometry(drawn(trace, 100, 2_000), { form: 'wide' });
    expect(strokes(path(whole, 'message message--cross'))).toBe(2);
  });

  it('draws a line that leaves the window on its true slope to where it crosses the edge', () => {
    // n1 is at 68 and n2 at 108 across; the axis runs from 40 to 1,200 for 100 to 1,000.
    const lostLater = [...booted, sent(800, 1, 0, 1, entries, 1_500), lost(1_500, 1, 0, 1)];
    // Lost at 60% of the way across, at 1,500: at 1,000 it is 2/7 of the way to that point.
    expect(
      path(geometry(drawn(lostLater, 100, 1_000), { form: 'wide' }), 'message message--entries'),
    ).toBe('M942.2 68L1200 74.9');
    const deliveredLater = [
      ...booted,
      sent(800, 1, 0, 1, entries, 1_500),
      delivered(1_500, 1, 0, 1, entries),
    ];
    expect(
      path(
        geometry(drawn(deliveredLater, 100, 1_000), { form: 'wide' }),
        'message message--entries',
      ),
    ).toBe('M942.2 68L1200 79.4');
    // Sent at 50 and delivered at 150: at 100 it is half way across.
    const sentBefore = [
      ...booted,
      sent(50, 1, 0, 1, entries, 150),
      delivered(150, 1, 0, 1, entries),
    ];
    expect(
      path(geometry(drawn(sentBefore, 100, 1_000), { form: 'wide' }), 'message message--entries'),
    ).toBe('M40 88L104.4 108');
  });

  it('clips the drawing to its frame, the stretch of the time axis the window covers', () => {
    const wide = geometry(drawn([...elected, ...clients], 100, 1_000), { form: 'wide' });
    expect(wide.frame).toEqual({ x: 40, y: 0, width: 1_160, height: wide.height });
    const tall = geometry(drawn([...elected, ...clients], 100, 1_000), { form: 'tall' });
    expect(tall.frame).toEqual({ x: 0, y: 40, width: tall.width, height: 980 });
    // Every message lies inside it.
    for (const kind of ['message message--vote', 'message message--entries']) {
      for (const [x] of points(path(wide, kind)).flat()) {
        expect(x).toBeGreaterThanOrEqual(40);
        expect(x).toBeLessThanOrEqual(1_200);
      }
    }
  });

  describe('the ends of an operation', () => {
    // c1 is at 280 across: 68 for n1, four gaps of 40 to n5, then 52 to the first client.
    const C1 = 280;
    const trace = [
      ...booted,
      // Asked before the window and answered inside it.
      asked(50, 5, 1),
      { kind: 'completed', at: at(400), client: n(5), number: 1, result: { kind: 'written' } },
      // Asked inside it and answered inside it.
      asked(500, 5, 2),
      { kind: 'completed', at: at(700), client: n(5), number: 2, result: { kind: 'written' } },
      // Asked inside it and not answered.
      asked(800, 5, 3),
    ] satisfies TraceEvent[];
    const [before = [], inside = [], open = []] = points(
      [
        path(geometry(drawn(trace, 100, 1_000), { form: 'wide' }), 'operation'),
        path(geometry(drawn(trace, 100, 1_000), { form: 'wide' }), 'operation operation--open'),
      ].join(''),
    );
    const across = (shape: [number, number][], x: number): number[] =>
      shape.filter((point) => point[0] === x).map((point) => point[1]);

    it('starts one asked before the window at the edge, with a square end', () => {
      expect(Math.min(...before.map(([x]) => x))).toBe(40);
      expect(across(before, 40).sort((a, b) => a - b)).toEqual([C1 - 11, C1 + 11]);
    });

    it('starts and ends one asked and answered inside the window with ends of its own, wider than the bar', () => {
      const start = Math.min(...inside.map(([x]) => x));
      const end = Math.max(...inside.map(([x]) => x));
      expect(start).toBeCloseTo(40 + (400 / 900) * 1_160, 1);
      expect(Math.min(...across(inside, start))).toBe(C1 - 14);
      expect(Math.max(...across(inside, start))).toBe(C1 + 14);
      expect(Math.min(...across(inside, end))).toBe(C1 - 14);
      expect(Math.max(...across(inside, end))).toBe(C1 + 14);
    });

    it('draws one with no answer open at its far end', () => {
      expect(Math.max(...open.map(([x]) => x))).toBe(1_200);
      expect(across(open, 1_200).sort((a, b) => a - b)).toEqual([C1 - 11, C1 + 11]);
      // The far end is cut back to a point in the middle: the bar is open there.
      expect(open).toContainEqual([1_194, C1]);
    });
  });

  it('ends a dropped line in a cross near where it was sent', () => {
    const drawing = geometry(drawn(elected, 0, 1_000), { form: 'wide' });
    const [x = 0] = (path(drawing, 'message message--cross').match(/-?[\d.]+/g) ?? []).map(Number);
    // 300 of 1,000 microseconds along a 1,160 long axis that starts at 40: x = 388, less the cross.
    expect(x).toBeCloseTo(388 - 4.5, 1);
  });

  it('keeps the tall picture 360 wide whatever its faults are called', () => {
    const short = geometry(
      drawn([...elected, ...clients, fault(500, { kind: 'isolate', node: n(2) })], 0, 1_000),
      { form: 'tall' },
    );
    const long = geometry(
      drawn(
        [...elected, ...clients, fault(500, { kind: 'partition', side: [n(0), n(1)] })],
        0,
        1_000,
      ),
      { form: 'tall' },
    );
    expect(short.width).toBe(360);
    expect(long.width).toBe(360);
  });

  it("sets every fault's name inside the tall picture, a word too long for the gutter smaller", () => {
    const faults: Fault[] = [
      { kind: 'partition', side: [n(0), n(1)] },
      { kind: 'pause', node: n(1), forMicros: at(1_500_000) },
      { kind: 'clock-rate', node: n(0), partsPerMillion: 4_000_000 },
      { kind: 'slow-link', a: n(0), b: n(4), extraMicros: at(5_000_000) },
      { kind: 'cut-link', a: n(2), b: n(3) },
    ];
    const drawing = geometry(
      drawn(
        [...elected, ...clients, ...faults.map((what, place) => fault(400 + place * 120, what))],
        0,
        1_000,
      ),
      { form: 'tall' },
    );
    expect(drawing.width).toBe(360);
    const left = (label: Label): number => {
      const width = label.text.length * 7.2 * label.scale;
      return label.anchor === 'end'
        ? label.x - width
        : label.anchor === 'middle'
          ? label.x - width / 2
          : label.x;
    };
    for (const label of drawing.labels) {
      expect(left(label), label.text).toBeGreaterThanOrEqual(0);
    }
    // "partition" is broken from what follows it, and drawn smaller rather than cut.
    const partition = drawing.labels.find((label) => label.text === 'partition');
    expect(partition?.scale).toBeLessThan(1);
    expect(drawing.labels.filter((label) => label.scale !== 1).map((label) => label.text)).toEqual(
      expect.arrayContaining(['partition']),
    );
    // A name that fits keeps the full size.
    expect(drawing.labels.find((label) => label.text === 'n1 n2 |')?.scale).toBe(1);
  });

  it("writes a fault's name in the tall picture's gutter, under its time and clear of the ticks", () => {
    // A tick every tenth of a second, one of them at the fault.
    const drawing = geometry(
      drawn([...elected, fault(500_000, { kind: 'heal-all' })], 0, 1_000_000),
      { form: 'tall' },
    );
    expect(drawing.ticks).toHaveLength(11);
    const firstLane = Math.min(...drawing.names.map((name) => name.x));
    const names = drawing.labels.filter((label) => label.strong);
    expect(names.map((label) => label.text).join(' ')).toBe('heal all');
    for (const label of names) {
      expect(label.anchor).toBe('end');
      expect(label.x).toBeLessThan(firstLane - 16);
      for (const tick of drawing.ticks) {
        expect(Math.abs(tick.y - label.y)).toBeGreaterThanOrEqual(16);
      }
    }
  });

  it('names a lane that ends as leader at its clear end, past everything drawn', () => {
    const drawing = geometry(drawn(elected, 0, 1_000), { form: 'wide', roles: true });
    const roles = drawing.labels.filter((label) => !label.strong);
    expect(roles.map((label) => label.text)).toEqual(['leader, term 1']);
    for (const label of roles) {
      expect(label.x).toBeGreaterThan(Math.max(...xs(drawing)));
      expect(label.x + label.text.length * 7.2).toBeLessThanOrEqual(drawing.width);
    }
    expect(geometry(drawn(elected, 0, 1_000), { form: 'wide' }).labels).toEqual([]);
  });

  it('draws the whole run as a strip of lanes and fault marks, with a stretch marked on it', () => {
    const trace = [...elected, ...clients, fault(500, { kind: 'isolate', node: n(2) })];
    const drawing = geometry(drawn(trace, 0, 1_000), {
      form: 'strip',
      length: 300,
      marked: { from: at(400), to: at(600) },
    });
    expect(kinds(drawing)).toEqual([
      'mark',
      'lane lane--follower',
      'lane lane--candidate',
      'lane lane--leader',
    ]);
    expect(drawing.names.map((name) => name.text)).toEqual(['n1', 'n2', 'n3', 'n4', 'n5']);
    // The axis starts at the 32 wide gutter and is 300 long.
    expect(drawing.marked).toMatchObject({ x: 152, width: 60 });
  });
});
