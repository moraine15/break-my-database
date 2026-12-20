import { describe, expect, it } from 'vitest';
import { geometry } from '../../src/picture/geometry.ts';
import type { Drawing } from '../../src/picture/geometry.ts';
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
