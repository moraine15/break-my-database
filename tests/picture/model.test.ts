import { beforeAll, describe, expect, it } from 'vitest';
import { recordedRun } from '../../src/build/recorded-run.ts';
import type { RecordedRun } from '../../src/build/recorded-run.ts';
import type { Fault } from '../../src/engine/kernel/faults.ts';
import { MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { micros, nodeId } from '../../src/engine/kernel/units.ts';
import type { Op, Result } from '../../src/engine/kv/store.ts';
import type { Message } from '../../src/engine/raft/messages.ts';
import { index, term } from '../../src/engine/raft/types.ts';
import type { Role } from '../../src/engine/raft/types.ts';
import { traceLine } from '../../src/engine/record/print.ts';
import type { TraceEvent } from '../../src/engine/record/trace.ts';
import { CHAOS, createRun, ENGINE_VERSION, SERVERS } from '../../src/engine/run.ts';
import { geometry } from '../../src/picture/geometry.ts';
import { caption, createPictureModel, finding, picture } from '../../src/picture/model.ts';
import type { Lane, Picture, PictureModel, Window } from '../../src/picture/model.ts';
import { picture as reference } from './reference.ts';

const at = micros;
const n = nodeId;
// The first client's id comes after the five servers'.
const C1 = n(5);
const C2 = n(6);

const heartbeat: Message = {
  kind: 'append-entries',
  term: term(1),
  prevLogIndex: index(0),
  prevLogTerm: term(0),
  entries: [],
  leaderCommit: index(0),
};
const entries: Message = { ...heartbeat, entries: [{ term: term(1), command: { kind: 'noop' } }] };
const appended: Message = { kind: 'append-result', term: term(1), success: true, index: index(1) };
const matched: Message = { kind: 'append-result', term: term(1), success: true, index: index(0) };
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

const fault = (time: number, what: Fault, applied = true): TraceEvent => ({
  kind: 'fault',
  at: at(time),
  fault: what,
  applied,
});

function sent(
  time: number,
  id: number,
  from: number,
  to: number,
  message: Message,
  arrivals: readonly number[],
): TraceEvent {
  return {
    kind: 'sent',
    at: at(time),
    id,
    from: n(from),
    to: n(to),
    message,
    arrivals: arrivals.map(at),
  };
}

function delivered(
  time: number,
  id: number,
  from: number,
  to: number,
  message: Message,
): TraceEvent {
  return { kind: 'delivered', at: at(time), id, from: n(from), to: n(to), message };
}

const invoked = (time: number, client: number, number: number, op: Op): TraceEvent => ({
  kind: 'invoked',
  at: at(time),
  client: n(client),
  number,
  op,
});

const completed = (time: number, client: number, number: number, result: Result): TraceEvent => ({
  kind: 'completed',
  at: at(time),
  client: n(client),
  number,
  result,
});

/** Five servers booted at 0 as followers of term 0. */
const booted: TraceEvent[] = [0, 1, 2, 3, 4].map((node) => role(0, node, 'follower', 0));
/** An event long after every window below, changing nothing: the run is known past their ends. */
const later = role(9_000_000, 4, 'follower', 0);

const window = (from: number, to: number, heartbeats = true) => ({
  from: at(from),
  to: at(to),
  heartbeats,
});

function lane(drawn: Picture, node: number): Lane {
  const found = drawn.lanes[node];
  if (found === undefined) {
    throw new Error(`no lane ${String(node)}`);
  }
  return found;
}

describe('the lanes of a picture', () => {
  it('names one lane per server', () => {
    const drawn = picture(booted, SERVERS, window(0, 1_000));
    expect(drawn.lanes.map((one) => [one.node, one.name])).toEqual([
      [0, 'n1'],
      [1, 'n2'],
      [2, 'n3'],
      [3, 'n4'],
      [4, 'n5'],
    ]);
    expect(drawn.from).toBe(0);
    expect(drawn.to).toBe(1_000);
  });

  it('draws a lane with no events in the window as one span of its earlier state', () => {
    const trace = [...booted, role(100, 0, 'candidate', 1), role(200, 0, 'leader', 1), later];
    const drawn = picture(trace, SERVERS, window(1_000, 2_000));
    expect(lane(drawn, 0).spans).toEqual([{ from: 1_000, to: 2_000, state: 'leader', term: 1 }]);
    expect(lane(drawn, 1).spans).toEqual([{ from: 1_000, to: 2_000, state: 'follower', term: 0 }]);
  });

  it('splits a lane where its role changes inside the window', () => {
    const trace = [...booted, role(300, 0, 'candidate', 1), role(500, 0, 'leader', 1), later];
    const drawn = picture(trace, SERVERS, window(100, 1_000));
    expect(lane(drawn, 0).spans).toEqual([
      { from: 100, to: 300, state: 'follower', term: 0 },
      { from: 300, to: 500, state: 'candidate', term: 1 },
      { from: 500, to: 1_000, state: 'leader', term: 1 },
    ]);
  });

  it('shows a server as crashed from an applied crash to its restart', () => {
    const trace = [
      ...booted,
      fault(300, { kind: 'crash', node: n(1) }),
      fault(400, { kind: 'crash', node: n(2) }, false),
      fault(700, { kind: 'restart', node: n(1) }),
      role(700, 1, 'follower', 0),
      later,
    ];
    const drawn = picture(trace, SERVERS, window(0, 1_000));
    expect(lane(drawn, 1).spans).toEqual([
      { from: 0, to: 300, state: 'follower', term: 0 },
      { from: 300, to: 700, state: 'crashed', term: 0 },
      { from: 700, to: 1_000, state: 'follower', term: 0 },
    ]);
    expect(lane(drawn, 2).spans).toEqual([{ from: 0, to: 1_000, state: 'follower', term: 0 }]);
  });

  it('splits a lane where its term changes and its role does not', () => {
    const trace = [...booted, role(300, 3, 'follower', 2), role(600, 3, 'follower', 3), later];
    const drawn = picture(trace, SERVERS, window(100, 1_000));
    expect(lane(drawn, 3).spans).toEqual([
      { from: 100, to: 300, state: 'follower', term: 0 },
      { from: 300, to: 600, state: 'follower', term: 2 },
      { from: 600, to: 1_000, state: 'follower', term: 3 },
    ]);
  });

  it('ends every lane at the newest moment it knows, when the window reaches past it', () => {
    const trace = [...booted, role(300, 0, 'candidate', 1), role(500, 0, 'leader', 1)];
    const drawn = picture(trace, SERVERS, window(100, 1_000));
    expect(drawn.knownUntil).toBe(500);
    expect(lane(drawn, 0).spans).toEqual([
      { from: 100, to: 300, state: 'follower', term: 0 },
      { from: 300, to: 500, state: 'candidate', term: 1 },
    ]);
    for (const each of drawn.lanes) {
      expect(each.spans.at(-1)?.to).toBe(500);
      expect(each.spans.every((span) => span.from < 500)).toBe(true);
    }
  });

  it('draws no lane where the window starts after the newest moment it knows', () => {
    const trace = [...booted, role(300, 0, 'candidate', 1)];
    const drawn = picture(trace, SERVERS, window(400, 1_000));
    expect(drawn.knownUntil).toBe(400);
    expect(drawn.lanes.every((each) => each.spans.length === 0)).toBe(true);
  });

  it('runs every lane to the window end, when the window is wholly in the past of a longer run', () => {
    const trace = [...booted, role(300, 0, 'candidate', 1), role(2_000, 0, 'leader', 1)];
    const drawn = picture(trace, SERVERS, window(100, 1_000));
    expect(lane(drawn, 0).spans).toEqual([
      { from: 100, to: 300, state: 'follower', term: 0 },
      { from: 300, to: 1_000, state: 'candidate', term: 1 },
    ]);
    expect(drawn.lanes.every((each) => each.spans.at(-1)?.to === 1_000)).toBe(true);
  });
});

describe('the lines that cross the edge of a picture', () => {
  const lost = (time: number, id: number, from: number, to: number): TraceEvent => ({
    kind: 'lost',
    at: at(time),
    id,
    from: n(from),
    to: n(to),
    message: entries,
    why: 'server-down',
    held: false,
  });

  it('says that a line sent inside the window and lost after it runs on past the window', () => {
    const trace = [...booted, sent(800, 1, 0, 1, entries, [1_500]), lost(1_500, 1, 0, 1)];
    const [line] = picture(trace, SERVERS, window(100, 1_000)).lines;
    expect(line).toMatchObject({ sentAt: 800, endedAt: 1_000, startsBefore: false });
    expect(line).toMatchObject({ trueSentAt: 800, trueEndedAt: 1_500, dueAt: 1_500 });
    expect(line?.endsAfter).toBe(true);
  });

  it('says that a copy still on its way when the trace ends runs on past the window, to an end not known', () => {
    const trace = [...booted, sent(900, 2, 0, 1, entries, [1_100])];
    const [line] = picture(trace, SERVERS, window(100, 1_000)).lines;
    expect(line).toMatchObject({ sentAt: 900, endedAt: 1_000, startsBefore: false });
    expect(line).toMatchObject({ trueSentAt: 900, trueEndedAt: null, dueAt: 1_100 });
    expect(line?.endsAfter).toBe(true);
  });

  it('says that a line sent before the window and delivered inside it starts before the window', () => {
    const trace = [...booted, sent(50, 3, 0, 1, entries, [150]), delivered(150, 3, 0, 1, entries)];
    const [line] = picture(trace, SERVERS, window(100, 1_000)).lines;
    expect(line).toMatchObject({ sentAt: 100, endedAt: 150, outcome: 'delivered' });
    expect(line?.startsBefore).toBe(true);
    expect(line?.endsAfter).toBe(false);
  });

  it('says neither of a line wholly inside the window', () => {
    const trace = [...booted, sent(200, 4, 0, 1, entries, [250]), delivered(250, 4, 0, 1, entries)];
    const [line] = picture(trace, SERVERS, window(100, 1_000)).lines;
    expect(line).toMatchObject({ startsBefore: false, endsAfter: false, outcome: 'delivered' });
  });
});

describe('the lines of a picture', () => {
  it('clamps a message sent before the window and delivered inside it, and keeps its true times', () => {
    const trace = [...booted, sent(50, 1, 0, 1, entries, [150]), delivered(150, 1, 0, 1, entries)];
    expect(picture(trace, SERVERS, window(100, 1_000)).lines).toEqual([
      {
        id: 1,
        from: 0,
        to: 1,
        kind: 'entries',
        sentAt: 100,
        endedAt: 150,
        trueSentAt: 50,
        trueEndedAt: 150,
        dueAt: 150,
        outcome: 'delivered',
        startsBefore: true,
        endsAfter: false,
      },
    ]);
  });

  it('ends a dropped message where it was sent', () => {
    const trace: TraceEvent[] = [
      ...booted,
      { kind: 'dropped', at: at(200), id: 2, from: n(0), to: n(2), message: vote, why: 'link-cut' },
    ];
    expect(picture(trace, SERVERS, window(0, 1_000)).lines).toEqual([
      {
        id: 2,
        from: 0,
        to: 2,
        kind: 'vote',
        sentAt: 200,
        endedAt: 200,
        trueSentAt: 200,
        trueEndedAt: 200,
        dueAt: null,
        outcome: 'dropped',
        startsBefore: false,
        endsAfter: false,
      },
    ]);
  });

  it('ends a lost message where it was lost', () => {
    const trace: TraceEvent[] = [
      ...booted,
      sent(200, 3, 2, 3, voteRequest, [260]),
      {
        kind: 'lost',
        at: at(260),
        id: 3,
        from: n(2),
        to: n(3),
        message: voteRequest,
        why: 'server-down',
        held: false,
      },
    ];
    expect(picture(trace, SERVERS, window(0, 1_000)).lines).toEqual([
      {
        id: 3,
        from: 2,
        to: 3,
        kind: 'vote-request',
        sentAt: 200,
        endedAt: 260,
        trueSentAt: 200,
        trueEndedAt: 260,
        dueAt: 260,
        outcome: 'lost',
        startsBefore: false,
        endsAfter: false,
      },
    ]);
  });

  it('draws one line per copy of a doubled message, both with its id', () => {
    const trace = [
      ...booted,
      sent(200, 4, 0, 4, entries, [230, 250]),
      delivered(230, 4, 0, 4, entries),
      delivered(250, 4, 0, 4, entries),
    ];
    expect(picture(trace, SERVERS, window(0, 1_000)).lines).toEqual([
      {
        id: 4,
        from: 0,
        to: 4,
        kind: 'entries',
        sentAt: 200,
        endedAt: 230,
        trueSentAt: 200,
        trueEndedAt: 230,
        dueAt: 230,
        outcome: 'delivered',
        startsBefore: false,
        endsAfter: false,
      },
      {
        id: 4,
        from: 0,
        to: 4,
        kind: 'entries',
        sentAt: 200,
        endedAt: 250,
        trueSentAt: 200,
        trueEndedAt: 250,
        dueAt: 250,
        outcome: 'delivered',
        startsBefore: false,
        endsAfter: false,
      },
    ]);
  });

  it('ends each copy of a doubled message at its own arrival, whichever was sent first', () => {
    // The copy due later is listed first: it must not take the earlier delivery.
    const trace = [
      ...booted,
      sent(200, 4, 0, 4, entries, [250, 230]),
      delivered(230, 4, 0, 4, entries),
      {
        kind: 'lost',
        at: at(250),
        id: 4,
        from: n(0),
        to: n(4),
        message: entries,
        why: 'server-down',
        held: false,
      } satisfies TraceEvent,
    ];
    const lines = picture(trace, SERVERS, window(0, 1_000)).lines;
    expect(lines.map((line) => [line.endedAt, line.outcome])).toEqual([
      [250, 'lost'],
      [230, 'delivered'],
    ]);
  });

  it('leaves out lines wholly before or after the window', () => {
    const trace = [
      ...booted,
      sent(10, 1, 0, 1, entries, [20]),
      delivered(20, 1, 0, 1, entries),
      sent(2_000, 2, 0, 1, entries, [2_010]),
      delivered(2_010, 2, 0, 1, entries),
    ];
    expect(picture(trace, SERVERS, window(100, 1_000)).lines).toEqual([]);
  });

  it('draws a request and a reply between a client and a server', () => {
    const request: Message = { kind: 'request', number: 1, op: { kind: 'read', key: 'x' } };
    const reply: Message = { kind: 'result', number: 1, result: { kind: 'read', value: null } };
    const redirect: Message = { kind: 'not-leader', number: 2, leader: n(0) };
    const trace = [
      ...booted,
      sent(100, 1, 5, 0, request, [110]),
      delivered(110, 1, 5, 0, request),
      sent(110, 2, 0, 5, reply, [120]),
      delivered(120, 2, 0, 5, reply),
      sent(130, 3, 1, 6, redirect, [140]),
      delivered(140, 3, 1, 6, redirect),
    ];
    expect(picture(trace, SERVERS, window(0, 1_000)).lines).toEqual([
      {
        id: 1,
        from: 5,
        to: 0,
        kind: 'request',
        sentAt: 100,
        endedAt: 110,
        trueSentAt: 100,
        trueEndedAt: 110,
        dueAt: 110,
        outcome: 'delivered',
        startsBefore: false,
        endsAfter: false,
      },
      {
        id: 2,
        from: 0,
        to: 5,
        kind: 'reply',
        sentAt: 110,
        endedAt: 120,
        trueSentAt: 110,
        trueEndedAt: 120,
        dueAt: 120,
        outcome: 'delivered',
        startsBefore: false,
        endsAfter: false,
      },
      {
        id: 3,
        from: 1,
        to: 6,
        kind: 'reply',
        sentAt: 130,
        endedAt: 140,
        trueSentAt: 130,
        trueEndedAt: 140,
        dueAt: 140,
        outcome: 'delivered',
        startsBefore: false,
        endsAfter: false,
      },
    ]);
  });

  it('leaves out heartbeats with no entries and their results unless heartbeats is true, and nothing else', () => {
    const trace = [
      ...booted,
      sent(100, 1, 0, 1, heartbeat, [110]),
      delivered(110, 1, 0, 1, heartbeat),
      sent(110, 2, 1, 0, matched, [120]),
      delivered(120, 2, 1, 0, matched),
      sent(200, 3, 0, 1, entries, [210]),
      delivered(210, 3, 0, 1, entries),
      sent(210, 4, 1, 0, appended, [220]),
      delivered(220, 4, 1, 0, appended),
      sent(300, 5, 2, 3, voteRequest, [310]),
      delivered(310, 5, 2, 3, voteRequest),
      sent(310, 6, 3, 2, vote, [320]),
      delivered(320, 6, 3, 2, vote),
    ];
    const ids = (heartbeats: boolean): number[] =>
      picture(trace, SERVERS, window(0, 1_000, heartbeats)).lines.map((line) => line.id);
    expect(ids(true)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(ids(false)).toEqual([3, 4, 5, 6]);
  });

  it('leaves out a refused result after a heartbeat with heartbeats false, and draws it with true', () => {
    const refused: Message = {
      kind: 'append-result',
      term: term(2),
      success: false,
      index: index(0),
    };
    const trace = [
      ...booted,
      sent(100, 1, 0, 1, heartbeat, [110]),
      delivered(110, 1, 0, 1, heartbeat),
      sent(110, 2, 1, 0, refused, [120]),
      delivered(120, 2, 1, 0, refused),
    ];
    const ids = (heartbeats: boolean): number[] =>
      picture(trace, SERVERS, window(0, 1_000, heartbeats)).lines.map((line) => line.id);
    expect(ids(true)).toEqual([1, 2]);
    expect(ids(false)).toEqual([]);
  });
});

describe('the bars of a picture', () => {
  it('cuts an operation answered after the window at its end, and leaves one with no answer open', () => {
    const trace = [
      ...booted,
      invoked(300, 5, 1, { kind: 'write', key: 'x', value: 21 }),
      invoked(400, 6, 1, { kind: 'read', key: 'y' }),
      completed(1_200, 6, 1, { kind: 'read', value: 37 }),
    ];
    expect(picture(trace, SERVERS, window(0, 1_000)).bars).toEqual([
      {
        client: C1,
        name: 'c1',
        from: 300,
        to: null,
        label: 'write x = 21',
        startsBefore: false,
        endsAfter: false,
        openUntil: 1_000,
      },
      {
        client: C2,
        name: 'c2',
        from: 400,
        to: 1_000,
        label: 'read y',
        startsBefore: false,
        endsAfter: true,
        openUntil: null,
      },
    ]);
  });

  it('leaves an operation with no answer open up to the newest moment the model knows', () => {
    const trace = [
      ...booted,
      invoked(300, 5, 1, { kind: 'read', key: 'x' }),
      role(700, 0, 'follower', 0),
    ];
    const drawn = picture(trace, SERVERS, window(0, 1_000));
    expect(drawn.knownUntil).toBe(700);
    expect(drawn.bars).toMatchObject([{ to: null, endsAfter: false, openUntil: 700 }]);
    // A window that ends before the newest moment knows the run to its end.
    expect(picture(trace, SERVERS, window(0, 500)).knownUntil).toBe(500);
  });

  it('ends an operation given up when its client asks again, and draws it in no later window', () => {
    const trace = [
      ...booted,
      invoked(100, 5, 1, { kind: 'read', key: 'x' }),
      invoked(400, 5, 2, { kind: 'read', key: 'y' }),
      completed(600, 5, 2, { kind: 'read', value: 1 }),
      role(2_000, 0, 'follower', 0),
    ];
    expect(picture(trace, SERVERS, window(0, 1_000)).bars).toMatchObject([
      { from: 100, to: null, openUntil: 400 },
      { from: 400, to: 600 },
    ]);
    expect(picture(trace, SERVERS, window(500, 1_000)).bars).toMatchObject([
      { from: 500, to: 600, startsBefore: true },
    ]);
  });

  it('labels an operation by what was asked and what came back', () => {
    const trace = [
      ...booted,
      invoked(50, 5, 1, { kind: 'write', key: 'x', value: 21 }),
      completed(150, 5, 1, { kind: 'written' }),
      invoked(200, 5, 2, { kind: 'read', key: 'y' }),
      completed(250, 5, 2, { kind: 'read', value: 37 }),
      invoked(300, 6, 1, { kind: 'cas', key: 'x', from: 21, to: 37 }),
      completed(350, 6, 1, { kind: 'cas', swapped: true }),
      invoked(400, 6, 2, { kind: 'cas', key: 'z', from: 1, to: 2 }),
      completed(450, 6, 2, { kind: 'cas', swapped: false }),
      invoked(500, 6, 3, { kind: 'read', key: 'z' }),
      completed(550, 6, 3, { kind: 'read', value: null }),
    ];
    expect(picture(trace, SERVERS, window(100, 1_000)).bars).toEqual([
      {
        client: C1,
        name: 'c1',
        from: 100,
        to: 150,
        label: 'write x = 21',
        startsBefore: true,
        endsAfter: false,
        openUntil: null,
      },
      {
        client: C1,
        name: 'c1',
        from: 200,
        to: 250,
        label: 'read y: 37',
        startsBefore: false,
        endsAfter: false,
        openUntil: null,
      },
      {
        client: C2,
        name: 'c2',
        from: 300,
        to: 350,
        label: 'x from 21 to 37: swapped',
        startsBefore: false,
        endsAfter: false,
        openUntil: null,
      },
      {
        client: C2,
        name: 'c2',
        from: 400,
        to: 450,
        label: 'z from 1 to 2: not swapped',
        startsBefore: false,
        endsAfter: false,
        openUntil: null,
      },
      {
        client: C2,
        name: 'c2',
        from: 500,
        to: 550,
        label: 'read z: nothing written yet',
        startsBefore: false,
        endsAfter: false,
        openUntil: null,
      },
    ]);
  });

  it('says that an operation asked before the window starts before it, and draws it from the edge', () => {
    const trace = [
      ...booted,
      invoked(50, 5, 1, { kind: 'read', key: 'x' }),
      invoked(100, 6, 1, { kind: 'read', key: 'y' }),
      completed(400, 5, 1, { kind: 'read', value: 3 }),
    ];
    expect(
      picture(trace, SERVERS, window(100, 1_000)).bars.map((bar) => [bar.from, bar.startsBefore]),
    ).toEqual([
      [100, true],
      [100, false],
    ]);
  });
});

describe('the marks of a picture', () => {
  it("names each fault in the window in the trace's own words", () => {
    const isolate = fault(2_000_001, { kind: 'isolate', node: n(2) });
    const heal = fault(4_000_001, { kind: 'heal-all' });
    const unapplied = fault(4_500_000, { kind: 'restart', node: n(1) }, false);
    const early = fault(10, { kind: 'crash', node: n(0) });
    const drawn = picture([...booted, early, isolate, heal, unapplied], SERVERS, window(100, 6e6));
    expect(drawn.marks).toEqual([
      { at: 2_000_001, text: 'cut off n3' },
      { at: 4_000_001, text: 'heal all' },
      { at: 4_500_000, text: 'restart n2 (not applied)' },
    ]);
    const lines = [isolate, heal, unapplied].map((event) => traceLine(event, SERVERS));
    drawn.marks.forEach((mark, place) => {
      expect(lines[place]).toContain(`fault: ${mark.text}`);
    });
  });

  it('lists the violations in the window', () => {
    const trace: TraceEvent[] = [
      ...booted,
      { kind: 'violation', at: at(500), invariant: 'one-leader-per-term', detail: 'n1 and n2' },
    ];
    expect(picture(trace, SERVERS, window(0, 1_000)).violations).toEqual([
      'one leader per term: n1 and n2',
    ]);
    expect(picture(trace, SERVERS, window(600, 1_000)).violations).toEqual([]);
  });
});

describe('the picture of the recorded run', { timeout: 60_000 }, () => {
  let run: RecordedRun;
  let whole: Picture;

  beforeAll(() => {
    run = recordedRun();
    whole = picture(run.trace, SERVERS, { from: at(0), to: run.until, heartbeats: true });
  });

  it('covers the whole window with the spans of every lane, with no gap or overlap', () => {
    expect(whole.lanes).toHaveLength(SERVERS);
    for (const { spans } of whole.lanes) {
      expect(spans[0]?.from).toBe(0);
      expect(spans.at(-1)?.to).toBe(run.until);
      spans.forEach((span, place) => {
        expect(span.from).toBeLessThan(span.to);
        const next = spans[place + 1];
        if (next !== undefined) {
          expect(next.from).toBe(span.to);
        }
      });
    }
  });

  it("cuts the operations answered just after the pages' windows at the window's end, and leaves none open", () => {
    // The home page's window, then the Lab's.
    const home = picture(run.trace, SERVERS, window(1_900_000, 2_600_000, false));
    const lab = picture(run.trace, SERVERS, window(1_800_000, 2_800_000, false));
    const cut = (drawn: Picture): string[] =>
      drawn.bars.filter((bar) => bar.endsAfter).map((bar) => bar.name);
    expect(cut(home)).toEqual(['c3']);
    expect(cut(lab)).toEqual(['c2', 'c3']);
    for (const drawn of [home, lab]) {
      expect(drawn.bars.filter((bar) => bar.to === null)).toEqual([]);
      for (const bar of drawn.bars.filter((one) => one.endsAfter)) {
        expect(bar.to).toBe(drawn.to);
      }
    }
  });

  it('has no violation and marks the two faults', () => {
    expect(whole.violations).toEqual([]);
    expect(whole.marks.map((mark) => mark.at)).toEqual([run.cutAt, run.healedAt]);
  });

  /** The election the cut caused, read from the trace itself: the term cut off, and who won next. */
  function election(): { term: number; node: number; at: number } {
    const roles = run.trace.filter((event) => event.kind === 'role');
    const cutTerm = roles.findLast(
      (event) => event.node === run.oldLeader && event.role === 'leader' && event.at <= run.cutAt,
    )?.term;
    const won = roles.find(
      (event) => event.role === 'leader' && event.at > run.cutAt && event.term > (cutTerm ?? 0),
    );
    if (cutTerm === undefined || won === undefined) {
      throw new Error('no election after the cut');
    }
    return { term: won.term, node: won.node, at: won.at };
  }
  const called = (node: number): string => `n${String(node + 1)}`;
  /** A length of time, to the nearest hundredth, with a non-breaking space before the unit. */
  const time = (micros: number): string =>
    `${(Math.round(micros / 10_000) / 100).toFixed(2)}\u00a0s`;
  /** A moment, cut to the hundredth that has passed. */
  const clock = (micros: number): string =>
    `${(Math.floor(micros / 10_000) / 100).toFixed(2)}\u00a0s`;

  it('finds in one sentence who took over, how soon, how many operations were answered, that one order explains them and that no rule was broken', () => {
    const won = election();
    const answered = run.operations.filter((operation) => operation.result !== null).length;
    expect(finding(run)).toBe(
      `${called(won.node)} took over ${time(won.at - run.cutAt)} after ${called(run.oldLeader)} was cut off; ${String(answered)} operations were answered, every answer is explained by one order, and no rule was broken.`,
    );
  });

  it('says so when a rule was broken', () => {
    const broken: RecordedRun = {
      ...run,
      trace: [
        ...run.trace,
        { kind: 'violation', at: run.until, invariant: 'log-matching', detail: 'n1 and n2' },
      ],
    };
    expect(finding(broken)).toMatch(
      / operations were answered, every answer is explained by one order, and a rule was broken: log matching\.$/,
    );
  });

  it('says so when no order explains the answers', () => {
    const unexplained: RecordedRun = {
      ...run,
      linearizable: {
        kind: 'violation',
        blocked: { key: 'x', order: [], value: null, stuck: [0] },
        steps: 1,
      },
    };
    expect(finding(unexplained)).toMatch(
      / operations were answered, no one order explains every answer, and no rule was broken\.$/,
    );
  });

  it('says so when the checker could not decide', () => {
    const undecided: RecordedRun = { ...run, linearizable: { kind: 'undecided', steps: 5 } };
    expect(finding(undecided)).toMatch(
      / operations were answered, whether one order explains every answer was not decided, and no rule was broken\.$/,
    );
  });

  it('captions the window around the cut with the cut, the election and the operations that waited', () => {
    const won = election();
    const waited = run.operations.filter(
      (operation) =>
        operation.invokedAt < won.at &&
        (operation.completedAt === null || operation.completedAt > won.at),
    ).length;
    expect(waited).toBeGreaterThan(0);
    const window = { from: at(run.cutAt - 100_000), to: at(won.at + 100_000) };
    expect(caption(run, window)).toBe(
      `${called(run.oldLeader)} was cut off at ${clock(run.cutAt)}. ${time(won.at - run.cutAt)} later ${called(won.node)} won term ${String(won.term)}; ${String(waited)} ${waited === 1 ? 'operation' : 'operations'} waited for a leader in between.`,
    );
  });

  it('leaves the waiting out of the caption when no operation waited', () => {
    const won = election();
    const window = { from: at(0), to: run.until };
    expect(caption({ ...run, operations: [] }, window)).toBe(
      `${called(run.oldLeader)} was cut off at ${clock(run.cutAt)}. ${time(won.at - run.cutAt)} later ${called(won.node)} won term ${String(won.term)}.`,
    );
  });

  it('refuses to caption a window that does not hold the cut and the election', () => {
    expect(() => caption(run, { from: at(0), to: run.cutAt })).toThrow(
      /does not hold the cut and the election/,
    );
  });
});

describe('the picture model, fed as the trace arrives', { timeout: 120_000 }, () => {
  let recorded: readonly TraceEvent[];
  let stormy: readonly TraceEvent[];

  beforeAll(() => {
    recorded = recordedRun().trace;
    const run = createRun({
      engineVersion: ENGINE_VERSION,
      plantedBug: null,
      chaos: CHAOS,
      seed: { high: 0, low: 1 },
      interventions: [],
    });
    run.runUntil(micros(MAX_RUN_MICROS));
    stormy = run.trace();
  });

  /** A model fed the trace in batches of `size` events. */
  function fed(trace: readonly TraceEvent[], size: number): PictureModel {
    const model = createPictureModel(SERVERS);
    for (let start = 0; start < trace.length; start += size) {
      model.add(trace.slice(start, start + size));
    }
    return model;
  }

  /**
   * `count` windows drawn from a fixed sequence: anywhere in the trace and a little past its end,
   * from a thousandth of a second to three seconds long, half of them with heartbeats.
   */
  function windows(trace: readonly TraceEvent[], count: number): Window[] {
    const end = trace.at(-1)?.at ?? 0;
    let state = 12_345;
    const next = (below: number): number => {
      state = (state * 48_271) % 2_147_483_647;
      return state % below;
    };
    return Array.from({ length: count }, (_, place) => {
      const length = 1_000 + next(3_000_000);
      const from = next(end + 500_000);
      return { from: at(from), to: at(from + length), heartbeats: place % 2 === 0 };
    });
  }

  it('draws the same window fed in batches of 1, 7 and 1,000 events as picture() over the whole trace', () => {
    for (const trace of [recorded, stormy]) {
      const models = [1, 7, 1_000].map((size) => fed(trace, size));
      for (const shown of windows(trace, 50)) {
        const whole = picture(trace, SERVERS, shown);
        for (const model of models) {
          expect(model.window(shown.from, shown.to, shown.heartbeats)).toEqual(whole);
        }
      }
      for (const model of models) {
        expect(model.events()).toBe(trace.length);
      }
    }
  });

  it('leaves the messages and the operations out for a strip, which draws neither, and nothing else', () => {
    const model = fed(stormy, 1_000);
    for (const shown of windows(stormy, 20)) {
      const whole = model.window(shown.from, shown.to, shown.heartbeats);
      const lanes = model.window(shown.from, shown.to, shown.heartbeats, 'lanes');
      expect(lanes).toEqual({ ...whole, lines: [], bars: [] });
      expect(geometry(lanes, { form: 'strip' })).toEqual(geometry(whole, { form: 'strip' }));
    }
  });

  it('draws every window as a scan of the whole trace does, but for what changed on purpose', () => {
    // What changed on purpose is left out: the lines' true times and due arrival, the bars' edges
    // and open reach (an answer after the window was a null `to`), the newest known moment, and
    // every line of a doubled message, whose copies are now paired with their ends by arrival.
    // An operation given up by its client also ends now; no run of the engine gives one up.
    const same = (drawn: Picture, doubled: ReadonlySet<number>) => ({
      ...drawn,
      knownUntil: undefined,
      lines: drawn.lines
        .filter((line) => !doubled.has(line.id))
        .map((line) => ({
          id: line.id,
          from: line.from,
          to: line.to,
          kind: line.kind,
          sentAt: line.sentAt,
          endedAt: line.endedAt,
          outcome: line.outcome,
          startsBefore: line.startsBefore,
          endsAfter: line.endsAfter,
        })),
      bars: drawn.bars.map((bar) => ({
        client: bar.client,
        name: bar.name,
        from: bar.from,
        to: bar.endsAfter ? null : bar.to,
        label: bar.label,
      })),
    });
    for (const trace of [recorded, stormy]) {
      const doubled = new Set(
        trace.flatMap((event) =>
          event.kind === 'sent' && event.arrivals.length > 1 ? [event.id] : [],
        ),
      );
      const model = fed(trace, 333);
      for (const shown of windows(trace, 50)) {
        const scanned = reference(trace, SERVERS, shown);
        const drawn = model.window(shown.from, shown.to, shown.heartbeats);
        // Lanes now end at the newest moment the model knows: where a window reaches past the
        // trace's last event, the scan's lanes, which ran on to the window's end, are cut there.
        // The cut is worked out from the trace itself, not taken from the model it checks.
        const newest = trace.at(-1)?.at ?? shown.from;
        const known = Math.min(Math.max(newest, shown.from), shown.to);
        expect(same(drawn, doubled)).toEqual({
          ...scanned,
          knownUntil: undefined,
          lanes: scanned.lanes.map((each) => ({
            ...each,
            spans: each.spans
              .filter((span) => span.from < known)
              .map((span) => (span.to > known ? { ...span, to: known } : span)),
          })),
          lines: scanned.lines.filter((line) => !doubled.has(line.id)),
        });
      }
    }
  });

  it('finds the first event at or after a moment', () => {
    const model = fed(stormy, 1_000);
    const end = stormy.at(-1)?.at ?? 0;
    for (const time of [0, 1, 999_999, 1_000_000, 50_123_456, end, end + 1]) {
      const found = stormy.findIndex((event) => event.at >= time);
      expect(model.indexAt(at(time))).toBe(found < 0 ? stormy.length : found);
    }
  });

  it('forgets the events after a point and takes another way from there, as a model fed only that way', () => {
    // The recorded run, and the same seed with no fault: the same until the cut.
    const description = recordedRun().description;
    const run = createRun({ ...description, interventions: [] });
    run.runUntil(recordedRun().until);
    const other = run.trace();
    const parted = other.findIndex(
      (event, place) => JSON.stringify(event) !== JSON.stringify(recorded[place]),
    );
    expect(parted).toBeGreaterThan(1_000);

    const model = fed(recorded, 1_000);
    model.keep(parted);
    expect(model.events()).toBe(parted);
    model.add(other.slice(parted));
    const only = fed(other, 1_000);
    expect(model.events()).toBe(other.length);
    for (const shown of windows(other, 50)) {
      expect(model.window(shown.from, shown.to, shown.heartbeats)).toEqual(
        only.window(shown.from, shown.to, shown.heartbeats),
      );
    }
  });

  it('takes the same way again after forgetting the middle of a stormy run', () => {
    const model = fed(stormy, 1_000);
    const middle = Math.floor(stormy.length / 2);
    model.keep(middle);
    model.add(stormy.slice(middle));
    const once = fed(stormy, 1_000);
    for (const shown of windows(stormy, 50)) {
      expect(model.window(shown.from, shown.to, shown.heartbeats)).toEqual(
        once.window(shown.from, shown.to, shown.heartbeats),
      );
    }
  });

  it('draws a second of a 60,000-event run in under 5 ms, near its start and near its end', () => {
    const model = fed(stormy, 1_000);
    const end = stormy.at(-1)?.at ?? 0;
    const average = (from: number): number => {
      const to = from + 1_000_000;
      for (let warm = 0; warm < 10; warm += 1) {
        model.window(at(from), at(to), true);
      }
      const started = performance.now();
      for (let call = 0; call < 100; call += 1) {
        model.window(at(from), at(to), call % 2 === 0);
      }
      return (performance.now() - started) / 100;
    };
    expect(average(1_000_000)).toBeLessThan(5);
    expect(average(end - 1_000_000)).toBeLessThan(5);
  });
});
