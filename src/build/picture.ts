import { unreachable } from '../engine/assert.ts';
import { micros, nodeId } from '../engine/kernel/units.ts';
import type { Micros, NodeId } from '../engine/kernel/units.ts';
import type { Message } from '../engine/raft/messages.ts';
import { invariantWords, seconds, traceLine } from '../engine/record/print.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import { SERVERS } from '../engine/run.ts';
import type { RecordedRun } from './recorded-run.ts';

// A trace as what a drawing needs: lanes, lines, bars and marks, all in virtual time and nothing
// about pixels. The words are the trace's own, from print.ts.

export type LaneState = 'follower' | 'candidate' | 'leader' | 'crashed';
export interface LaneSpan {
  readonly from: Micros;
  readonly to: Micros;
  readonly state: LaneState;
  readonly term: number;
}
/** One per server, n1 to n5. */
export interface Lane {
  readonly node: NodeId;
  readonly name: string;
  readonly spans: readonly LaneSpan[];
}
export type LineKind = 'vote-request' | 'vote' | 'entries' | 'entries-result' | 'request' | 'reply';
export interface Line {
  readonly id: number;
  readonly from: NodeId;
  readonly to: NodeId;
  readonly kind: LineKind;
  readonly sentAt: Micros;
  /** Delivered, lost, or (dropped at sending) sentAt. */
  readonly endedAt: Micros;
  /**
   * What became of it. Meaningful only when `endsAfter` is false: past the window, it may be
   * what happened later, or (for a copy whose end the trace never records) nothing known.
   */
  readonly outcome: 'delivered' | 'lost' | 'dropped';
  /** Sent before the window: `sentAt` is the window's start, not when it was sent. */
  readonly startsBefore: boolean;
  /**
   * Ends after the window, or the trace never records its end: `endedAt` is the window's end,
   * and nothing happened to it there.
   */
  readonly endsAfter: boolean;
}
/** One client operation. */
export interface Bar {
  readonly client: NodeId;
  /** c1 to c4. */
  readonly name: string;
  readonly from: Micros;
  /** null: no answer inside the window. */
  readonly to: Micros | null;
  /** "write x = 21", "read y: 37", "x from 21 to 37: swapped". */
  readonly label: string;
}
/** A fault, in print.ts's words. */
export interface Mark {
  readonly at: Micros;
  readonly text: string;
}
export interface Picture {
  readonly from: Micros;
  readonly to: Micros;
  readonly lanes: readonly Lane[];
  readonly lines: readonly Line[];
  readonly bars: readonly Bar[];
  readonly marks: readonly Mark[];
  readonly violations: readonly string[];
}

export interface Window {
  readonly from: Micros;
  readonly to: Micros;
  /** `false` leaves out the heartbeats that carry no entries, and their results. */
  readonly quiet: boolean;
}

type Invoked = Extract<TraceEvent, { kind: 'invoked' }>;
type Completed = Extract<TraceEvent, { kind: 'completed' }>;
type Role = Extract<TraceEvent, { kind: 'role' }>;

const HUNDREDTH = 10_000;

/** A server is n1, n2, ...; a client, whose id comes after the servers', is c1, c2, .... */
function name(node: NodeId, servers: number): string {
  return node < servers ? `n${String(node + 1)}` : `c${String(node - servers + 1)}`;
}

/**
 * What print.ts says of an event after its time and the first ": ". print.ts exports only the
 * whole line, so the words are cut from it: "isolate n3" for a fault, "write x = 21" for an
 * invocation, "37" for a result.
 */
function words(event: TraceEvent, servers: number): string {
  const time = `${seconds(event.at).padStart(10)}  `;
  const text = traceLine(event, servers).slice(time.length);
  return text.slice(text.indexOf(': ') + 2);
}

function lineKind(message: Message): LineKind {
  switch (message.kind) {
    case 'request-vote':
      return 'vote-request';
    case 'vote':
      return 'vote';
    case 'append-entries':
      return 'entries';
    case 'append-result':
      return 'entries-result';
    case 'request':
      return 'request';
    case 'result':
    case 'not-leader':
      return 'reply';
    default:
      return unreachable(message);
  }
}

/** Every lane from `from` to `to`, its first span the state the events before `from` left it in. */
function lanes(trace: readonly TraceEvent[], servers: number, from: Micros, to: Micros): Lane[] {
  const done: LaneSpan[][] = Array.from({ length: servers }, () => []);
  // Each server's state and term now, and since when inside the window.
  const now = Array.from(
    { length: servers },
    (): { state: LaneState; term: number; since: Micros } => ({
      state: 'follower',
      term: 0,
      since: from,
    }),
  );

  function change(node: NodeId, at: Micros, state: LaneState, term: number): void {
    const current = now[node];
    const spans = done[node];
    // A change at the window's end or later would make a span of no length.
    if (current === undefined || spans === undefined || at >= to) {
      return;
    }
    if (current.state === state && current.term === term) {
      return;
    }
    // A change before the window, or at the instant of the last one, only replaces the state.
    if (at > current.since) {
      spans.push({ from: current.since, to: at, state: current.state, term: current.term });
      current.since = at;
    }
    current.state = state;
    current.term = term;
  }

  for (const event of trace) {
    if (event.kind === 'role') {
      change(event.node, event.at, event.role, event.term);
    } else if (event.kind === 'fault' && event.applied) {
      const { fault } = event;
      if (fault.kind === 'crash' || fault.kind === 'restart') {
        const term = now[fault.node]?.term ?? 0;
        change(fault.node, event.at, fault.kind === 'crash' ? 'crashed' : 'follower', term);
      }
    }
  }

  return now.map((current, node) => {
    const id = nodeId(node);
    const spans = [...(done[node] ?? [])];
    spans.push({ from: current.since, to, state: current.state, term: current.term });
    return { node: id, name: name(id, servers), spans };
  });
}

interface Copy {
  readonly id: number;
  readonly from: NodeId;
  readonly to: NodeId;
  readonly kind: LineKind;
  readonly sentAt: Micros;
  /** Where it was due to arrive, for a copy still on its way when the trace ends. */
  readonly arrival: Micros;
  /** A heartbeat with no entries, or the result of one. */
  readonly quiet: boolean;
  ended: Micros | null;
  outcome: Line['outcome'];
}

/** Every copy of every message in the trace, in the order they were sent. */
function copies(trace: readonly TraceEvent[]): Copy[] {
  const all: Copy[] = [];
  // The copies of each message, by id, that have not yet arrived or been lost.
  const onTheWay = new Map<number, Copy[]>();
  // By server: whether the last append-entries delivered to it carried no entries. A server
  // sends an append-result only in answer to one, right after it is delivered.
  const heardHeartbeat = new Map<NodeId, boolean>();

  const quiet = (message: Message, from: NodeId): boolean =>
    message.kind === 'append-entries'
      ? message.entries.length === 0
      : message.kind === 'append-result' && heardHeartbeat.get(from) === true;

  for (const event of trace) {
    switch (event.kind) {
      case 'sent': {
        const { id, from, to, message, at } = event;
        const kind = lineKind(message);
        const isQuiet = quiet(message, from);
        const waiting = onTheWay.get(id) ?? [];
        for (const arrival of event.arrivals) {
          const copy: Copy = {
            id,
            from,
            to,
            kind,
            sentAt: at,
            arrival,
            quiet: isQuiet,
            ended: null,
            outcome: 'delivered',
          };
          all.push(copy);
          waiting.push(copy);
        }
        onTheWay.set(id, waiting);
        break;
      }
      case 'dropped': {
        const { id, from, to, message, at } = event;
        all.push({
          id,
          from,
          to,
          kind: lineKind(message),
          sentAt: at,
          arrival: at,
          quiet: quiet(message, from),
          ended: at,
          outcome: 'dropped',
        });
        break;
      }
      case 'delivered':
      case 'lost': {
        const copy = onTheWay.get(event.id)?.shift();
        if (copy !== undefined) {
          copy.ended = event.at;
          copy.outcome = event.kind;
        }
        const { message } = event;
        if (event.kind === 'delivered' && message.kind === 'append-entries') {
          heardHeartbeat.set(event.to, message.entries.length === 0);
        }
        break;
      }
      default:
        break;
    }
  }
  return all;
}

interface Asked {
  readonly invoked: Invoked;
  completed: Completed | null;
}

function bars(trace: readonly TraceEvent[], servers: number, from: Micros, to: Micros): Bar[] {
  const asked: Asked[] = [];
  // Each client's open operation: a client has one at a time.
  const open = new Map<NodeId, Asked>();
  for (const event of trace) {
    if (event.kind === 'invoked') {
      const operation: Asked = { invoked: event, completed: null };
      asked.push(operation);
      open.set(event.client, operation);
    } else if (event.kind === 'completed') {
      const operation = open.get(event.client);
      if (operation?.invoked.number === event.number) {
        operation.completed = event;
        open.delete(event.client);
      }
    }
  }

  const drawn: Bar[] = [];
  for (const { invoked, completed } of asked) {
    const end = completed?.at ?? Infinity;
    if (invoked.at > to || end < from) {
      continue;
    }
    const answered = completed !== null && completed.at <= to ? completed : null;
    const asking = words(invoked, servers);
    // A write has one answer, so its label leaves it out.
    const label =
      answered === null || answered.result.kind === 'written'
        ? asking
        : `${asking}: ${words(answered, servers)}`;
    drawn.push({
      client: invoked.client,
      name: name(invoked.client, servers),
      from: micros(Math.max(invoked.at, from)),
      to: answered === null ? null : answered.at,
      label,
    });
  }
  return drawn;
}

/**
 * The part of a trace between `from` and `to` (both included) as a picture. Server-to-server
 * heartbeats that carry no entries can be left out with `quiet: false`.
 *
 * A line belongs to the window if any part of it does, and its times are clamped to the window.
 * `startsBefore` and `endsAfter` say where a clamped line goes on past the window's edge; a line
 * whose end the trace never records (still on its way when the trace ends) ends after it.
 */
export function picture(trace: readonly TraceEvent[], servers: number, window: Window): Picture {
  const { from, to, quiet } = window;
  const clamp = (time: number): Micros => micros(Math.min(Math.max(time, from), to));
  const inside = (time: Micros): boolean => time >= from && time <= to;

  const lines: Line[] = [];
  for (const copy of copies(trace)) {
    const end = copy.ended ?? copy.arrival;
    if (copy.sentAt > to || end < from || (copy.quiet && !quiet)) {
      continue;
    }
    const endsAfter = copy.ended === null || copy.ended > to;
    lines.push({
      id: copy.id,
      from: copy.from,
      to: copy.to,
      kind: copy.kind,
      sentAt: clamp(copy.sentAt),
      endedAt: endsAfter ? to : clamp(end),
      outcome: copy.outcome,
      startsBefore: copy.sentAt < from,
      endsAfter,
    });
  }

  const marks: Mark[] = [];
  const violations: string[] = [];
  for (const event of trace) {
    if (event.kind === 'fault' && inside(event.at)) {
      marks.push({ at: event.at, text: words(event, servers) });
    } else if (event.kind === 'violation' && inside(event.at)) {
      violations.push(`${invariantWords(event.invariant)}: ${event.detail}`);
    }
  }

  return {
    from,
    to,
    lanes: lanes(trace, servers, from, to),
    lines,
    bars: bars(trace, servers, from, to),
    marks,
    violations,
  };
}

/** A span of time to two decimals of a second: 312000 is "0.31". */
function hundredths(time: number): string {
  const rounded = Math.round(time / HUNDREDTH);
  return `${String(Math.floor(rounded / 100))}.${String(rounded % 100).padStart(2, '0')}`;
}

/** A few plain sentences saying what the picture shows: who led, what was cut, who took over, and the verdict. */
export function summary(run: RecordedRun): string {
  const { trace, oldLeader, newLeader, cutAt, healedAt } = run;
  const called = (node: NodeId): string => name(node, SERVERS);
  const roles = trace.filter((event): event is Role => event.kind === 'role');

  const led = roles.findLast(
    (event) => event.node === oldLeader && event.role === 'leader' && event.at <= cutAt,
  );
  if (led === undefined) {
    throw new Error('the recorded run has no leader before the cut');
  }
  const won = roles.find(
    (event) => event.role === 'leader' && event.term > led.term && event.at > cutAt,
  );
  if (won === undefined) {
    throw new Error('the recorded run elects no leader after the cut');
  }

  const last = roles.findLast((event) => event.node === oldLeader);
  const after =
    last?.role === 'follower'
      ? `${called(oldLeader)} followed ${called(newLeader)}`
      : `${called(oldLeader)} was a ${String(last?.role)} in term ${String(last?.term)}`;

  const answered = run.operations.filter((operation) => operation.result !== null).length;
  const broken = new Set(
    trace.flatMap((event) => (event.kind === 'violation' ? [invariantWords(event.invariant)] : [])),
  );
  const verdict =
    broken.size === 0 ? 'no rule was broken' : `a rule was broken: ${[...broken].join(', ')}`;

  return [
    `${called(oldLeader)} led term ${String(led.term)}.`,
    `At ${seconds(cutAt)} s it was cut off from the other servers; ${called(won.node)} won term ${String(won.term)} ${hundredths(won.at - cutAt)} s later.`,
    `After the heal at ${seconds(healedAt)} s, ${after}.`,
    `${String(answered)} ${answered === 1 ? 'operation was' : 'operations were'} answered and ${verdict}.`,
  ].join(' ');
}
