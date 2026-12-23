import { describe, expect, it } from 'vitest';
import { geometry, labelBox } from '../../src/picture/geometry.ts';
import type { Drawing, Form } from '../../src/picture/geometry.ts';
import { recordedRun } from '../../src/build/recorded-run.ts';
import { createPictureModel, picture } from '../../src/picture/model.ts';
import type { Fault } from '../../src/engine/kernel/faults.ts';
import { micros, nodeId } from '../../src/engine/kernel/units.ts';
import type { Message } from '../../src/engine/raft/messages.ts';
import { index, term } from '../../src/engine/raft/types.ts';
import type { Role } from '../../src/engine/raft/types.ts';
import type { TraceEvent } from '../../src/engine/record/trace.ts';
import { CHAOS, createRun, ENGINE_VERSION, SERVERS } from '../../src/engine/run.ts';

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

// A trace is in time order, as a run writes it: the fixtures below are put together from parts,
// so they are sorted first (a stable sort keeps the order of events at one instant).
const drawn = (trace: readonly TraceEvent[], from: number, to: number) =>
  picture(
    [...trace].sort((one, other) => one.at - other.at),
    SERVERS,
    { from: at(from), to: at(to), heartbeats: true },
  );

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
      // Asked inside it and not answered: the trace goes on past the window without an answer.
      asked(800, 5, 3),
      role(1_500, 0, 'follower', 0),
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

    it('cuts one answered after the window square at the edge, with no notch', () => {
      const later = [
        ...trace.slice(0, -1),
        { kind: 'completed', at: at(1_100), client: n(5), number: 3, result: { kind: 'written' } },
      ] satisfies TraceEvent[];
      const drawing = geometry(drawn(later, 100, 1_000), { form: 'wide' });
      expect(kinds(drawing)).not.toContain('operation operation--open');
      const cut = points(path(drawing, 'operation')).at(-1) ?? [];
      expect(Math.max(...cut.map(([x]) => x))).toBe(1_200);
      expect(across(cut, 1_200).sort((a, b) => a - b)).toEqual([C1 - 11, C1 + 11]);
      expect(cut.filter(([x]) => x > 1_190 && x < 1_200)).toEqual([]);
    });

    it('draws one with no answer open only up to the newest moment the model knows', () => {
      const drawing = geometry(drawn(trace.slice(0, -1), 100, 1_000), { form: 'wide' });
      const stub = points(path(drawing, 'operation operation--open')).at(-1) ?? [];
      // Asked at 800, the newest event: nothing is known after it, so there is nothing to draw
      // but the plainest stub.
      expect(Math.min(...stub.map(([x]) => x))).toBeCloseTo(40 + (700 / 900) * 1_160, 1);
      expect(Math.max(...stub.map(([x]) => x))).toBeLessThan(950);
    });

    it('keeps the square start of a short bar cut by the window, and draws a short open one plain', () => {
      const short = [
        ...booted,
        // Asked before the window and answered 3 microseconds into it: about 4 px long.
        asked(50, 5, 1),
        { kind: 'completed', at: at(103), client: n(5), number: 1, result: { kind: 'written' } },
        // Asked 2 microseconds before the newest event and not answered.
        asked(500, 6, 1),
        role(502, 0, 'follower', 0),
      ] satisfies TraceEvent[];
      const drawing = geometry(drawn(short, 100, 1_000), { form: 'wide' });
      const [cut = []] = points(path(drawing, 'operation'));
      expect(Math.max(...cut.map(([x]) => x)) - 40).toBeLessThan(6);
      expect(across(cut, 40).sort((a, b) => a - b)).toEqual([C1 - 11, C1 + 11]);
      // The open stub is a plain block: no end wider than its bar, no notch.
      const [stub = []] = points(path(drawing, 'operation operation--open'));
      expect(stub).toHaveLength(4);
      expect(new Set(stub.map(([, y]) => y))).toEqual(new Set([C1 + 30 - 11, C1 + 30 + 11]));
    });
  });

  describe('a message on its way', () => {
    // n1 at 68 to n2 at 108, sent at 800 and due at 1,500.
    const onItsWay = [...booted, sent(800, 1, 0, 1, entries, 1_500)];
    const newest = (time: number): TraceEvent => role(time, 0, 'follower', 0);

    it('is drawn on its true slope toward its due arrival, up to the newest moment known, with no end mark', () => {
      const drawing = geometry(drawn([...onItsWay, newest(900)], 100, 1_000), { form: 'wide' });
      // At 900, 1/7 of the way to its arrival: 68 + 40 / 7.
      expect(path(drawing, 'message message--entries')).toBe('M942.2 68L1071.1 73.7');
      expect(kinds(drawing)).not.toContain('message message--cross');
    });

    it('keeps its slope once its arrival is known, and then ends at its target', () => {
      const along = (time: number): number => 40 + ((time - 100) / 1_900) * 1_160;
      const [before = []] = points(
        path(
          geometry(drawn([...onItsWay, newest(900)], 100, 2_000), { form: 'wide' }),
          'message message--entries',
        ),
      );
      const [after = []] = points(
        path(
          geometry(drawn([...onItsWay, delivered(1_500, 1, 0, 1, entries)], 100, 2_000), {
            form: 'wide',
          }),
          'message message--entries',
        ),
      );
      expect(after).toEqual([
        [Math.round(along(800) * 10) / 10, 68],
        [Math.round(along(1_500) * 10) / 10, 108],
      ]);
      expect(before[0]).toEqual(after[0]);
      const slope = (line: [number, number][]): number => {
        const [[x1, y1] = [0, 0], [x2, y2] = [0, 0]] = line;
        return (y2 - y1) / (x2 - x1);
      };
      expect(slope(before)).toBeCloseTo(slope(after), 2);
    });

    it('is cut by the frame on that slope when it is due after the window', () => {
      const drawing = geometry(drawn([...onItsWay, newest(1_600)], 100, 1_000), { form: 'wide' });
      expect(path(drawing, 'message message--entries')).toBe('M942.2 68L1200 79.4');
    });
  });

  it('cuts messages and operations to the frame, and draws lanes, crosses and fault marks whole', () => {
    const drawing = geometry(
      drawn([...elected, ...clients, fault(100, { kind: 'isolate', node: n(2) })], 100, 1_000),
      { form: 'wide' },
    );
    expect(drawing.paths.filter((one) => one.clipped).map((one) => one.kind)).toEqual([
      'message message--vote-request',
      'message message--vote',
      'message message--entries',
      'operation operation--open',
    ]);
    expect(drawing.paths.filter((one) => !one.clipped).map((one) => one.kind)).toEqual([
      'mark',
      'message message--cross',
      'lane lane--follower',
      'lane lane--candidate',
      'lane lane--leader',
    ]);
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
        [
          ...elected,
          ...clients,
          fault(500, { kind: 'pause', node: n(4), forMicros: at(1_882_439) }),
        ],
        0,
        1_000,
      ),
      { form: 'tall' },
    );
    expect(short.width).toBe(360);
    expect(long.width).toBe(360);
  });

  it("sets every fault's name inside the tall picture, a word too long for the gutter at its full size", () => {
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
    for (const label of drawing.labels) {
      expect(labelBox(label).x, label.text).toBeGreaterThanOrEqual(0);
    }
    // "5.000000" is broken from what is around it, and runs on toward the first lane, which it does
    // not reach; every other line ends where the ticks do.
    const firstLane = Math.min(...drawing.names.map((name) => name.x));
    const ends = (said: string): number =>
      drawing.labels.find((label) => label.text === said)?.x ?? 0;
    expect(ends('5.000000')).toBeGreaterThan(ends('n1 n2 |'));
    for (const label of drawing.labels) {
      expect(label.scale, label.text).toBe(1);
      expect(label.x, label.text).toBeLessThan(firstLane - 4);
    }
  });

  it('puts paper behind a word that runs out of the gutter of the tall picture, and behind no other', () => {
    // The mark of the second fault starts at the gutter's end, inside the first one's long number.
    const slow: Fault = { kind: 'slow-link', a: n(0), b: n(4), extraMicros: at(5_000_000) };
    const drawing = geometry(
      drawn([...elected, fault(400, slow), fault(500, { kind: 'heal-all' })], 0, 1_000),
      { form: 'tall' },
    );
    const [firstMark, secondMark] = points(path(drawing, 'mark'));
    const gutter = secondMark?.[0]?.[0] ?? 0;
    const firstLane = Math.min(...drawing.names.map((name) => name.x));
    const wide = drawing.labels.filter((label) => label.x > gutter);
    expect(wide.map((label) => label.text)).toEqual(['5.000000']);
    for (const label of drawing.labels) {
      if (!wide.includes(label)) {
        expect(label.ground, label.text).toBeNull();
        continue;
      }
      const [ground, words] = [label.ground, labelBox(label)];
      if (ground === null) throw new Error('no paper behind it');
      expect(ground.x).toBeLessThan(words.x);
      expect(ground.x + ground.width).toBeGreaterThan(words.x + words.width);
      // It covers neither the lane, half a leader's line wide, nor the fault's own mark, nor a line
      // of the name above it.
      expect(ground.x + ground.width).toBeLessThanOrEqual(firstLane - 3.5);
      expect(ground.y).toBeGreaterThan(firstMark?.[0]?.[1] ?? Infinity);
      expect(ground).toMatchObject({ y: words.y, height: words.height });
    }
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

  it.each<[string, number, number, string[]]>([
    // A server crashes and is back 1.4 ms later: no tenth of a second falls in the window.
    ['no tenth of a second', 150_000, 172_000, ['0.15', '0.16', '0.17']],
    ['one', 13_150_000, 13_200_000, ['13.15', '13.16', '13.17', '13.18', '13.19', '13.20']],
    ['two, which are enough', 80_790_000, 80_940_000, ['80.8', '80.9']],
  ])('marks hundredths of a second in a window that holds %s', (_, from, to, said) => {
    for (const form of ['wide', 'tall'] as const) {
      const { ticks } = geometry(drawn(booted, from, to), { form });
      expect(ticks.map((tick) => tick.text)).toEqual(said.map((time) => `${time}\u00a0s`));
    }
  });

  it.each<[number, number, string[]]>([
    [300, 120, ['0.0', '50.0', '100.0']],
    [300, 60, ['0.0', '20.0', '40.0', '60.0']],
    [780, 120, ['0.0', '20.0', '40.0', '60.0', '80.0', '100.0', '120.0']],
  ])(
    'marks a strip %i long of a run of %i s in steps whose times stand apart',
    (length, seconds, said) => {
      const { ticks } = geometry(drawn(booted, 0, seconds * 1_000_000), { form: 'strip', length });
      expect(ticks.map((tick) => tick.text)).toEqual(said.map((time) => `${time}\u00a0s`));
    },
  );

  describe('with an answer that no order explains', () => {
    // c2 reads an old value; c1's write lasts past the window.
    const read: TraceEvent[] = [
      asked(100, 5, 1),
      { kind: 'invoked', at: at(300), client: n(6), number: 1, op: { kind: 'read', key: 'z' } },
      {
        kind: 'completed',
        at: at(400),
        client: n(6),
        number: 1,
        result: { kind: 'read', value: 293 },
      },
      asked(500, 6, 2),
      asked(150, 8, 1),
    ];
    const trace = drawn([...elected, ...read], 0, 1_000);
    const wrong = { client: n(6), at: at(400) };

    it.each(['wide', 'tall'] as const)('marks it, and says it beside the mark, %s', (form) => {
      const plain = geometry(trace, { form });
      const drawing = geometry(trace, { form, wrong });
      const [[from, to] = []] = points(path(drawing, 'mark mark--answer'));
      if (from === undefined || to === undefined) throw new Error('no mark');
      const said = drawing.labels.filter((label) => !plain.labels.some((l) => l.y === label.y));
      expect(said.map((label) => label.text).join(' ')).toBe(
        'read z: 293, which no order explains',
      );
      // From the answer's own end, across the picture's foot, to the words' last line.
      const [time, across] = form === 'wide' ? [0, 1] : [1, 0];
      const length = form === 'wide' ? 1160 : 980;
      expect(from[time]).toBeCloseTo(40 + 0.4 * length - (form === 'wide' ? 1 : 0), 1);
      const row = drawing.names.find((name) => name.text === 'c2');
      const place = form === 'wide' ? (row?.y ?? 0) - 5 + 14 : (row?.x ?? 0);
      expect(from[across]).toBeCloseTo(place, 1);
      expect(to[1]).toBeGreaterThan(from[1]);
      expect(to[0]).toBe(from[0]);
      for (const label of said) {
        const words = labelBox(label);
        // Under everything the picture had, whole, and clear of the mark.
        expect(words.y).toBeGreaterThanOrEqual(plain.height - 4);
        expect(words.y + words.height).toBeLessThanOrEqual(drawing.height);
        expect(words.y + words.height).toBeLessThanOrEqual(to[1] + 4);
        expect(words.x).toBeGreaterThanOrEqual(0);
        expect(words.x + words.width <= from[0] - 4 || words.x >= from[0] + 4).toBe(true);
        expect(words.x + words.width).toBeLessThanOrEqual(drawing.width);
      }
      // Nothing else has changed.
      expect(drawing.width).toBe(plain.width);
      expect(drawing.paths.filter(({ kind }) => kind !== 'mark mark--answer')).toEqual(plain.paths);
    });

    it('stops where the picture does not hold that answer', () => {
      for (const other of [
        { client: n(6), at: at(401) },
        { client: n(5), at: at(400) },
      ]) {
        expect(() => geometry(trace, { form: 'wide', wrong: other })).toThrow(
          'the picture holds no answer to mark',
        );
      }
    });
  });

  it("leaves the faults' names out where the page asks, and keeps their marks", () => {
    const trace = [...elected, fault(500, { kind: 'isolate', node: n(2) })];
    for (const form of ['wide', 'tall'] as const) {
      const named = geometry(drawn(trace, 0, 1_000), { form });
      const bare = geometry(drawn(trace, 0, 1_000), { form, faultNames: false });
      expect(named.labels.some((label) => label.strong)).toBe(true);
      expect(bare.labels.some((label) => label.strong)).toBe(false);
      expect(path(bare, 'mark')).toBe(path(named, 'mark'));
    }
  });

  it('names a lane that ends as leader at its clear end, past everything drawn', () => {
    const drawing = geometry(drawn(elected, 0, 1_000), { form: 'wide', roles: true });
    const roles = drawing.labels.filter((label) => !label.strong);
    expect(roles.map((label) => label.text)).toEqual(['leader, term 1']);
    // Left out where the page would cut it, and the picture is no narrower for it.
    const [name] = roles;
    if (name === undefined) throw new Error('no name');
    const cut = geometry(drawn(elected, 0, 1_000), {
      form: 'wide',
      roles: true,
      seen: name.x + 60,
    });
    expect(cut).toEqual({ ...drawing, labels: drawing.labels.filter((label) => label.strong) });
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

describe('the names of faults close together', () => {
  // The forget-the-vote run: n4 crashes and restarts 1.4 ms later, in a picture of one second.
  const close = [
    ...booted,
    fault(159_012, { kind: 'crash', node: n(3) }),
    fault(160_456, { kind: 'restart', node: n(3) }),
    role(170_000, 0, 'follower', 0),
  ];
  const forms: [Form, number][] = [
    ['wide', 780],
    ['tall', 640],
    ['strip', 300],
  ];

  it.each(forms)(
    'do not print over each other, and stay inside the drawing, %s',
    (form, length) => {
      const drawing = geometry(drawn(close, 0, 1_000_000), { form, length });
      const named = drawing.labels.filter((label) => label.strong);
      expect(named.map((label) => label.text).join(' ')).toContain('crash n4');
      expect(named.map((label) => label.text).join(' ')).toContain('restart n4');
      const boxes = named.map(labelBox);
      for (const [place, one] of boxes.entries()) {
        expect(one.x).toBeGreaterThanOrEqual(0);
        expect(one.x + one.width).toBeLessThanOrEqual(drawing.width);
        for (const other of boxes.slice(place + 1)) {
          const apart =
            one.x + one.width <= other.x ||
            other.x + other.width <= one.x ||
            one.y + one.height <= other.y ||
            other.y + other.height <= one.y;
          expect(apart).toBe(true);
        }
      }
    },
  );

  // As Chromium draws them in the site's own face, bold, at 14px.
  it.each<[string, number]>([
    ['1.882439', 66.1],
    ['0.333333', 68.4],
    ['pause n5 for 1.882439 s', 162.1],
    ['clock of n3 at 0.25 times true speed, cut off n3', 309.4],
    ['split n1 n2 | n3 n4 n5', 135.1],
    ['slow the link n1-n5 by 5.000000 s', 226.7],
    ['mmwwmmww', 95.9],
  ])('are never thought narrower than they are drawn: "%s"', (said, drawnWide) => {
    const { width } = labelBox({
      x: 0,
      y: 0,
      text: said,
      anchor: 'start',
      strong: true,
      ground: null,
      scale: 1,
    });
    expect(width).toBeGreaterThanOrEqual(drawnWide);
    expect(width).toBeLessThan(drawnWide * 1.1);
  });

  /** Where each name stands, and the picture it has to stand in. */
  const placed = (faults: TraceEvent[], form: Form, length: number) => {
    const drawing = geometry(drawn([...booted, ...faults], 0, 1_000_000), { form, length });
    const named = drawing.labels.filter((label) => label.strong);
    for (const one of named.map(labelBox)) {
      expect(one.x).toBeGreaterThanOrEqual(0);
      expect(one.x + one.width).toBeLessThanOrEqual(drawing.width);
      expect(one.y).toBeGreaterThanOrEqual(0);
      expect(one.y + one.height).toBeLessThanOrEqual(drawing.height);
    }
    const [x = 0, y = 0] = points(path(drawing, 'mark'))[0]?.[0] ?? [];
    return { drawing, named, x, y };
  };

  // The Lab follows the run: a fault just put in is at the picture's far edge.
  it.each(forms.filter(([form]) => form !== 'tall'))(
    'are written to the left of a mark at the right edge, one or joined, %s',
    (form, length) => {
      const one = placed([fault(999_000, { kind: 'isolate', node: n(4) })], form, length);
      expect(one.named.map((label) => label.text)).toEqual(['cut off n5']);
      expect(one.named[0]).toMatchObject({ anchor: 'end', scale: 1 });
      expect(one.named[0]?.x).toBeCloseTo(one.x - 8, 1);
      expect(one.named[0]?.ground?.x).toBeGreaterThanOrEqual(0);

      const two = placed(
        [
          fault(990_000, { kind: 'crash', node: n(3) }),
          fault(999_000, { kind: 'isolate', node: n(4) }),
        ],
        form,
        length,
      );
      expect(two.named.map((label) => label.text)).toEqual(['crash n4, cut off n5']);
      expect(two.named[0]?.x).toBeCloseTo(two.x - 8, 1);
    },
  );

  it('are written above a mark at the lower edge of the tall picture, which keeps its height', () => {
    const { drawing, named, y } = placed(
      [
        fault(990_000, { kind: 'crash', node: n(3) }),
        fault(999_000, { kind: 'isolate', node: n(4) }),
      ],
      'tall',
      640,
    );
    expect(named.map((label) => label.text).join(' ')).toBe('crash n4, cut off n5');
    for (const label of named) expect(label.y).toBeLessThan(y);
    expect(drawing.height).toBe(40 + 640 + 16);
  });

  it.each([
    ['wide', 1_040, 400],
    ['tall', 980, 400],
  ] as const)(
    'stand before the mark where the page cuts the picture just after it, %s',
    (form, length, seen) => {
      // The mark is seen, a hair before the cut; without the cut its name has room after it.
      const time = Math.floor(((seen - 2 - 40) / length) * 1_000_000);
      const trace = drawn([...booted, fault(time, { kind: 'isolate', node: n(1) })], 0, 1_000_000);
      const along = (drawing: Drawing): [number, number][] =>
        drawing.labels
          .filter((label) => label.strong)
          .map(labelBox)
          .map((one) =>
            form === 'tall' ? [one.y, one.y + one.height] : [one.x, one.x + one.width],
          );
      const whole = geometry(trace, { form, length });
      const cut = geometry(trace, { form, length, seen });
      expect(Math.max(...along(whole).map(([, end]) => end))).toBeGreaterThan(seen);
      expect(along(cut)).toHaveLength(along(whole).length);
      for (const [start, end] of along(cut)) {
        expect(start).toBeGreaterThanOrEqual(0);
        expect(end).toBeLessThanOrEqual(seen);
      }
      // Nothing but the name has moved, and a picture seen to its end is the whole one.
      expect({ ...cut, labels: whole.labels, ticks: whole.ticks }).toEqual(whole);
      expect(geometry(trace, { form, length, seen: 5_000 })).toEqual(whole);
    },
  );

  it('stand after the mark all the same where there is no room before it', () => {
    const trace = drawn([...booted, fault(20_000, { kind: 'isolate', node: n(1) })], 0, 1_000_000);
    const cut = geometry(trace, { form: 'wide', length: 1_040, seen: 80 });
    expect(cut).toEqual(geometry(trace, { form: 'wide', length: 1_040 }));
    expect(cut.labels.map((label) => label.text)).toContain('cut off n2');
  });

  it.each(forms)(
    'join the name before them when they would be written over it or over its mark, %s',
    (form, length) => {
      // The first is named beside its mark; the second, at the edge, would come back over it.
      const { named } = placed(
        [
          fault(930_000, { kind: 'crash', node: n(3) }),
          fault(999_000, { kind: 'isolate', node: n(4) }),
        ],
        form,
        length,
      );
      expect(named.map((label) => label.text).join(' ')).toBe('crash n4, cut off n5');
    },
  );

  /** `count` faults of 1.88 s from 600,000 on, a microsecond apart: far too many to name together. */
  const crowd = (count: number): TraceEvent[] =>
    Array.from({ length: count }, (_, place) =>
      fault(600_000 + place, { kind: 'pause', node: n(place % 5), forMicros: at(1_882_439) }),
    );

  it.each<[Form, number]>([
    ['wide', 780],
    ['tall', 640],
  ])('are named in part where they are too many, the newest ones, %s', (form, length) => {
    const { named } = placed(crowd(40), form, length);
    const said = named.map((label) => label.text).join(' ');
    // The last one is the newest: 40 of them, from n1 on, end with n5.
    const [, last, rest] = /pause (n\d) for 1\.882439 s and (\d+) more$/.exec(said) ?? [];
    expect(last).toBe('n5');
    const kept = said.match(/pause/g)?.length ?? 0;
    expect(kept).toBeGreaterThanOrEqual(2);
    expect(kept + Number(rest)).toBe(40);
    for (const label of named) expect(14 * label.scale).toBeGreaterThanOrEqual(13);
  });

  it.each([780, 300])(
    'are left out of a strip %i long as soon as one of them does not fit, and the marks stay',
    (length) => {
      const few = placed([fault(100_000, { kind: 'heal-all' }), ...crowd(1)], 'strip', length);
      expect(few.named.map((label) => label.text).join(', ')).toBe(
        'heal all, pause n1 for 1.882439 s',
      );
      const many = placed([fault(100_000, { kind: 'heal-all' }), ...crowd(9)], 'strip', length);
      expect(many.named).toEqual([]);
      expect(strokes(path(many.drawing, 'mark'))).toBe(10);
    },
  );

  it('do not cover the last mark of the names before them', () => {
    // The first two are named together, to the left of the first mark. The third is named to the
    // left of its own, and would lie over the second mark, which no name stands beside.
    const pause = (time: number): TraceEvent =>
      fault(time, { kind: 'pause', node: n(4), forMicros: at(1_882_439) });
    const two = placed([pause(590_000), pause(718_000)], 'wide', 780);
    expect(two.named).toHaveLength(1);
    expect(two.named[0]?.anchor).toBe('end');
    const three = placed([pause(590_000), pause(718_000), pause(897_000)], 'wide', 780);
    expect(three.named).toHaveLength(1);
    expect(three.named[0]?.text).toBe(
      'pause n5 for 1.882439 s, pause n5 for 1.882439 s and 1 more',
    );
  });

  // What the Lab shows of a run with random faults: 40 to 80 of them in two minutes.
  it.each([1, 2, 0x9c41_07e3])(
    'can be read all through a run with random faults, seed %i',
    { timeout: 60_000 },
    (low) => {
      const run = createRun({
        engineVersion: ENGINE_VERSION,
        plantedBug: null,
        chaos: CHAOS,
        seed: { high: 0, low },
        interventions: [],
      });
      while (run.step());
      const model = createPictureModel(SERVERS);
      // The faults and the roles are all that names are made of.
      model.add(run.trace().filter((event) => event.kind === 'fault' || event.kind === 'role'));
      const end = run.now();
      expect(model.window(at(0), end, false).marks.length).toBeGreaterThan(20);

      // Places are rounded to a tenth, and their sums carry the noise of it.
      const NOISE = 0.01;
      const readable = (drawing: Drawing, where: string): void => {
        const named = drawing.labels.filter((label) => label.strong);
        const boxes = named.map(labelBox);
        for (const [place, one] of boxes.entries()) {
          expect(14 * (named[place]?.scale ?? 0), where).toBeGreaterThanOrEqual(13);
          expect(one.x, where).toBeGreaterThanOrEqual(-NOISE);
          expect(one.x + one.width, where).toBeLessThanOrEqual(drawing.width + NOISE);
          expect(one.y, where).toBeGreaterThanOrEqual(-NOISE);
          expect(one.y + one.height, where).toBeLessThanOrEqual(drawing.height + NOISE);
          for (const other of boxes.slice(place + 1)) {
            const apart =
              one.x + one.width <= other.x + NOISE ||
              other.x + other.width <= one.x + NOISE ||
              one.y + one.height <= other.y + NOISE ||
              other.y + other.height <= one.y + NOISE;
            expect(apart, `${where} ${JSON.stringify([one, other])}`).toBe(true);
          }
        }
      };
      // Every fault is named, or counted in the "and N more" beside those that are.
      const FIRST_WORDS = /\b(?:cut|split|crash|restart|pause|clock|slow|heal)\b/g;
      const accounted = (drawing: Drawing, faults: number, where: string): void => {
        const said = drawing.labels
          .filter((label) => label.strong)
          .map((label) => label.text)
          .join(' ');
        const more = [...said.matchAll(/ and (\d+) more/g)].map((found) => Number(found[1]));
        const names = said.match(FIRST_WORDS)?.length ?? 0;
        expect(
          more.reduce((sum, one) => sum + one, names),
          `${where}: ${said}`,
        ).toBe(faults);
      };
      const SECOND = 1_000_000;
      for (let now = SECOND; now <= end; now += SECOND / 2) {
        for (const length of [780, 300]) {
          const whole = model.window(at(0), at(now), false);
          readable(
            geometry(whole, { form: 'strip', length }),
            `strip ${String(length)} at ${String(now)}`,
          );
        }
        for (const width of [0.5, 1, 4, 10]) {
          const to = Math.max(now, width * SECOND);
          const window = model.window(at(to - width * SECOND), at(to), false);
          for (const [form, length] of [
            ['wide', 780],
            ['wide', 1_040],
            ['tall', 640],
            ['tall', 980],
          ] as const) {
            const drawing = geometry(window, { form, length });
            const where = `${form} ${String(length)}, ${String(width)} s to ${String(to)}`;
            readable(drawing, where);
            accounted(drawing, window.marks.length, where);
          }
        }
      }
      // The whole run in one picture, where most of its faults can only be counted.
      const whole = model.window(at(0), end, false);
      for (const [form, length] of [
        ['wide', 780],
        ['tall', 640],
      ] as const) {
        const drawing = geometry(whole, { form, length });
        const where = `${form}, the whole run`;
        readable(drawing, where);
        expect(drawing.labels.map((label) => label.text).join(' ')).toMatch(/ and \d+ more/);
        accounted(drawing, whole.marks.length, where);
      }
    },
  );

  it.each(forms)(
    'are drawn one to a fault when they are far apart, as the recorded run, %s',
    (form, length) => {
      const run = recordedRun();
      const whole = picture(run.trace, SERVERS, {
        from: at(0),
        to: run.stoppedAt,
        heartbeats: false,
      });
      const named = geometry(whole, { form, length }).labels.filter((label) => label.strong);
      const said = whole.marks.map((mark) => mark.text);
      if (form === 'tall') {
        expect(named.map((label) => label.text).join(' ')).toBe(said.join(' '));
      } else {
        expect(named.map((label) => label.text)).toEqual(said);
      }
    },
  );
});
