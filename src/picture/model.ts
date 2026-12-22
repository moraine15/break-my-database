import { unreachable } from '../engine/assert.ts';
import type { Linearizability } from '../engine/check/linearizable.ts';
import type { Operation } from '../engine/clients/history.ts';
import { micros, nodeId } from '../engine/kernel/units.ts';
import type { Micros, NodeId } from '../engine/kernel/units.ts';
import type { Message } from '../engine/raft/messages.ts';
import { faultText, invariantWords, opText, resultText } from '../engine/record/print.ts';
import type { TraceEvent } from '../engine/record/trace.ts';

// A trace as what a drawing needs: lanes, lines, bars and marks, all in virtual time and nothing
// about pixels. The words are the trace's own, from print.ts.
//
// One model serves the still pages, which feed it a whole recorded trace at build time, and the
// live Lab, which feeds it events as they arrive. It files each event as it comes, so drawing a
// window costs time for what the window holds, not for the whole run.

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
  /** When it was sent, clamped to the window. */
  readonly sentAt: Micros;
  /** Delivered, lost, or (dropped at sending) sentAt; clamped to the window. */
  readonly endedAt: Micros;
  /** When it was sent, even before the window. */
  readonly trueSentAt: Micros;
  /** When it was delivered, lost or dropped, even after the window; null if the trace never says. */
  readonly trueEndedAt: Micros | null;
  /**
   * When it was due to arrive, as fixed when it was sent (a pause may hold it longer); null for a
   * message dropped at sending, which was never due anywhere.
   */
  readonly dueAt: Micros | null;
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
  /** When it was asked, or the window's start if that was before it. */
  readonly from: Micros;
  /**
   * When it was answered, or the window's end if that was after it; null: no answer in the trace
   * the model holds.
   */
  readonly to: Micros | null;
  /** "write x = 21", "read y: 37", "x from 21 to 37: swapped". */
  readonly label: string;
  /** Asked before the window: `from` is the window's start, not when it was asked. */
  readonly startsBefore: boolean;
  /** Answered after the window: `to` is the window's end, not when it was answered. */
  readonly endsAfter: boolean;
  /**
   * With no answer, how far it is known to have waited inside the window: the newest moment the
   * model knows, or the moment its client gave it up and asked again. null when answered.
   */
  readonly openUntil: Micros | null;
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
  /**
   * The newest moment the model knows the run to, within the window: the time of its newest
   * event, or the window's end if that comes first (its start if the run had not reached it).
   */
  readonly knownUntil: Micros;
}

export interface Window {
  readonly from: Micros;
  readonly to: Micros;
  /** `true` draws the heartbeats that carry no entries, and their results; `false` leaves them out. */
  readonly heartbeats: boolean;
}

export interface PictureModel {
  /** Trace events in order, as they arrive. */
  add(events: readonly TraceEvent[]): void;
  /** Forgets every event after the first `count` (the run went back and took another way). */
  keep(count: number): void;
  events(): number;
  /** The part between `from` and `to` as a picture. Costs time for what the window holds, not for the whole run. */
  window(from: Micros, to: Micros, heartbeats: boolean): Picture;
  /** The index of the first event at or after `time` (events are in time order). */
  indexAt(time: Micros): number;
}

type Invoked = Extract<TraceEvent, { kind: 'invoked' }>;
type Completed = Extract<TraceEvent, { kind: 'completed' }>;
type Role = Extract<TraceEvent, { kind: 'role' }>;

const HUNDREDTH = 10_000;
/**
 * A copy on its way for longer than this (held at a paused server, or on a slow link) is also
 * filed under each second it spans, so a window finds it without looking back further than this.
 */
const LONG = 100_000;
const SECOND = 1_000_000;

/** A server is n1, n2, ...; a client, whose id comes after the servers', is c1, c2, .... */
function name(node: NodeId, servers: number): string {
  return node < servers ? `n${String(node + 1)}` : `c${String(node - servers + 1)}`;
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

/**
 * The first place in `list`, in order of `time`, whose time is at or after `time` (or, `strictly`,
 * after it); the list's length if there is none.
 */
function search<T>(
  list: readonly T[],
  timeOf: (item: T) => number,
  time: number,
  strictly = false,
): number {
  let low = 0;
  let high = list.length;
  // Halves the range each turn: about 17 turns for a whole run's trace.
  while (low < high) {
    const middle = (low + high) >>> 1;
    const item = list[middle];
    const at = item === undefined ? Infinity : timeOf(item);
    if (at < time || (strictly && at === time)) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

/** A server's state from a moment on, recorded only when it differs from the one before. */
interface LaneEntry {
  readonly at: Micros;
  readonly state: LaneState;
  readonly term: number;
}
const BOOTED: Omit<LaneEntry, 'at'> = { state: 'follower', term: 0 };

interface Copy {
  /** Its place among all copies, in the order they were sent. */
  readonly seq: number;
  readonly id: number;
  readonly from: NodeId;
  readonly to: NodeId;
  readonly kind: LineKind;
  readonly sentAt: Micros;
  /** Where it was due to arrive; for a dropped copy, when it was dropped. */
  readonly arrival: Micros;
  readonly dropped: boolean;
  /** A heartbeat with no entries, or the result of one. */
  readonly heartbeat: boolean;
  ended: Micros | null;
  outcome: Line['outcome'];
  /** The last second it is filed under as a long copy, or -1. */
  filedTo: number;
}

interface Asked {
  readonly seq: number;
  readonly invoked: Invoked;
  completed: Completed | null;
  /**
   * When its client asked something else while it was still open, giving it up: it is never
   * answered, and it waited until then.
   */
  abandonedAt: Micros | null;
}

interface Noted {
  readonly at: Micros;
  readonly text: string;
}

/** Everything filed from the events so far. */
interface Filed {
  /** By server. */
  readonly lanes: LaneEntry[][];
  /** In the order sent, so in time order. */
  readonly copies: Copy[];
  /** By message id: the copies not yet delivered or lost. */
  readonly onTheWay: Map<number, Copy[]>;
  /** By second: the long copies on their way at some moment of it. */
  readonly long: Map<number, Copy[]>;
  /**
   * By server: whether the last append-entries delivered to it carried no entries. A server
   * sends an append-result only in answer to one, right after it is delivered.
   */
  readonly heardHeartbeat: Map<NodeId, boolean>;
  /** Every operation, in the order asked. */
  readonly asked: Asked[];
  readonly byClient: Map<NodeId, Asked[]>;
  /** Each client's open operation: a client has one at a time. */
  readonly open: Map<NodeId, Asked>;
  readonly marks: Noted[];
  readonly violations: Noted[];
}

function nothingFiled(servers: number): Filed {
  return {
    lanes: Array.from({ length: servers }, (): LaneEntry[] => []),
    copies: [],
    onTheWay: new Map(),
    long: new Map(),
    heardHeartbeat: new Map(),
    asked: [],
    byClient: new Map(),
    open: new Map(),
    marks: [],
    violations: [],
  };
}

/** Files a long copy under every second from its sending to `until`, once each. */
function fileLong(filed: Filed, copy: Copy, until: number): void {
  const last = Math.floor(until / SECOND);
  // A pause lasts 30 seconds at most and a slow link adds 5, so a copy spans a few dozen seconds.
  const first = Math.max(Math.floor(copy.sentAt / SECOND), copy.filedTo + 1);
  for (let second = first; second <= last; second += 1) {
    const list = filed.long.get(second) ?? [];
    list.push(copy);
    filed.long.set(second, list);
  }
  copy.filedTo = Math.max(copy.filedTo, last);
}

/** Of the copies of a message still on their way, the one an end at `at` belongs to. */
function arrivingAt(waiting: readonly Copy[], at: Micros): number {
  let chosen = -1;
  waiting.forEach((copy, place) => {
    const best = waiting[chosen];
    if (
      best === undefined ||
      (best.arrival !== at && (copy.arrival === at || copy.arrival < best.arrival))
    ) {
      chosen = place;
    }
  });
  return chosen;
}

function file(filed: Filed, event: TraceEvent, servers: number): void {
  const change = (node: NodeId, at: Micros, state: LaneState, term: number): void => {
    const entries = filed.lanes[node];
    if (entries === undefined) {
      return;
    }
    const last = entries.at(-1) ?? BOOTED;
    if (last.state !== state || last.term !== term) {
      entries.push({ at, state, term });
    }
  };
  const isHeartbeat = (message: Message, from: NodeId): boolean =>
    message.kind === 'append-entries'
      ? message.entries.length === 0
      : message.kind === 'append-result' && filed.heardHeartbeat.get(from) === true;

  switch (event.kind) {
    case 'role':
      change(event.node, event.at, event.role, event.term);
      break;
    case 'fault': {
      const { fault } = event;
      if (event.applied && (fault.kind === 'crash' || fault.kind === 'restart')) {
        const term = filed.lanes[fault.node]?.at(-1)?.term ?? 0;
        change(fault.node, event.at, fault.kind === 'crash' ? 'crashed' : 'follower', term);
      }
      const text = faultText(fault, servers);
      filed.marks.push({ at: event.at, text: event.applied ? text : `${text} (not applied)` });
      break;
    }
    case 'violation':
      filed.violations.push({
        at: event.at,
        text: `${invariantWords(event.invariant)}: ${event.detail}`,
      });
      break;
    case 'sent': {
      const { id, from, to, message, at } = event;
      const kind = lineKind(message);
      const heartbeat = isHeartbeat(message, from);
      const waiting = filed.onTheWay.get(id) ?? [];
      for (const arrival of event.arrivals) {
        const copy: Copy = {
          seq: filed.copies.length,
          id,
          from,
          to,
          kind,
          sentAt: at,
          arrival,
          dropped: false,
          heartbeat,
          ended: null,
          outcome: 'delivered',
          filedTo: -1,
        };
        filed.copies.push(copy);
        waiting.push(copy);
        if (arrival - at > LONG) {
          fileLong(filed, copy, arrival);
        }
      }
      filed.onTheWay.set(id, waiting);
      break;
    }
    case 'dropped': {
      const { id, from, to, message, at } = event;
      filed.copies.push({
        seq: filed.copies.length,
        id,
        from,
        to,
        kind: lineKind(message),
        sentAt: at,
        arrival: at,
        dropped: true,
        heartbeat: isHeartbeat(message, from),
        ended: at,
        outcome: 'dropped',
        filedTo: -1,
      });
      break;
    }
    case 'delivered':
    case 'lost': {
      const waiting = filed.onTheWay.get(event.id) ?? [];
      const [copy] = waiting.splice(arrivingAt(waiting, event.at), 1);
      if (waiting.length === 0) {
        filed.onTheWay.delete(event.id);
      }
      if (copy !== undefined) {
        copy.ended = event.at;
        copy.outcome = event.kind;
        if (event.at - copy.sentAt > LONG) {
          fileLong(filed, copy, event.at);
        }
      }
      const { message } = event;
      if (event.kind === 'delivered' && message.kind === 'append-entries') {
        filed.heardHeartbeat.set(event.to, message.entries.length === 0);
      }
      break;
    }
    case 'invoked': {
      const operation: Asked = {
        seq: filed.asked.length,
        invoked: event,
        completed: null,
        abandonedAt: null,
      };
      // The engine's clients never do this (a client asks again only once answered), but a
      // trace from elsewhere might: the open one is given up now.
      const left = filed.open.get(event.client);
      if (left !== undefined) {
        left.abandonedAt = event.at;
      }
      filed.asked.push(operation);
      const own = filed.byClient.get(event.client) ?? [];
      own.push(operation);
      filed.byClient.set(event.client, own);
      filed.open.set(event.client, operation);
      break;
    }
    case 'completed': {
      const operation = filed.open.get(event.client);
      if (operation?.invoked.number === event.number) {
        operation.completed = event;
        filed.open.delete(event.client);
      }
      break;
    }
    default:
      unreachable(event);
  }
}

/**
 * Every lane from `from` to `knownUntil`, its first span the state the events up to `from` left it
 * in. A lane ends at the newest moment the model knows the run to: past it, nothing has happened
 * yet, as lines and open bars also stop there. A window wholly in the run's past ends at `to`.
 */
function lanes(filed: Filed, servers: number, from: Micros, knownUntil: Micros): Lane[] {
  const to = knownUntil;
  return filed.lanes.map((entries, node) => {
    const id = nodeId(node);
    const spans: LaneSpan[] = [];
    // The state at the window's start; then each change inside it. A change at the window's end
    // or later would make a span of no length.
    let place = search(entries, (entry) => entry.at, from, true);
    let current = entries[place - 1] ?? BOOTED;
    let since = from;
    for (let entry = entries[place]; entry !== undefined && entry.at < to; entry = entries[place]) {
      // Several changes at one instant: the last one stands.
      if (entry.at > since) {
        spans.push({ from: since, to: entry.at, state: current.state, term: current.term });
        since = entry.at;
      }
      current = entry;
      place += 1;
    }
    // A span of no length is not drawn: the model knows nothing past `since`.
    if (since < to) {
      spans.push({ from: since, to, state: current.state, term: current.term });
    }
    return { node: id, name: name(id, servers), spans };
  });
}

function lines(filed: Filed, from: Micros, to: Micros, heartbeats: boolean): Line[] {
  const clamp = (time: number): Micros => micros(Math.min(Math.max(time, from), to));
  // The long copies sent well before the window that may still be on their way in it, in the
  // order sent; then every copy sent from a little before the window to its end.
  const early = (filed.long.get(Math.floor(from / SECOND)) ?? [])
    .filter((copy) => copy.sentAt < from - LONG)
    .sort((a, b) => a.seq - b.seq);
  const nearby: Copy[] = [];
  const { copies } = filed;
  for (
    let place = search(copies, (copy) => copy.sentAt, from - LONG);
    place < copies.length;
    place += 1
  ) {
    const copy = copies[place];
    if (copy === undefined || copy.sentAt > to) {
      break;
    }
    nearby.push(copy);
  }

  const drawn: Line[] = [];
  for (const copy of [...early, ...nearby]) {
    const end = copy.ended ?? copy.arrival;
    if (copy.sentAt > to || end < from || (copy.heartbeat && !heartbeats)) {
      continue;
    }
    const endsAfter = copy.ended === null || copy.ended > to;
    drawn.push({
      id: copy.id,
      from: copy.from,
      to: copy.to,
      kind: copy.kind,
      sentAt: clamp(copy.sentAt),
      endedAt: endsAfter ? to : clamp(end),
      trueSentAt: copy.sentAt,
      trueEndedAt: copy.ended,
      dueAt: copy.dropped ? null : copy.arrival,
      outcome: copy.outcome,
      startsBefore: copy.sentAt < from,
      endsAfter,
    });
  }
  return drawn;
}

function bars(filed: Filed, servers: number, from: Micros, to: Micros, knownUntil: Micros): Bar[] {
  const endOf = (operation: Asked): number =>
    operation.completed?.at ?? operation.abandonedAt ?? Infinity;
  // Asked before the window and still waiting at its start: for each client, the last one asked
  // before it. A client's operations follow one another, so no earlier one can still be waiting.
  const shown: Asked[] = [];
  for (const own of filed.byClient.values()) {
    const last = own[search(own, (operation) => operation.invoked.at, from) - 1];
    if (last !== undefined && endOf(last) >= from) {
      shown.push(last);
    }
  }
  shown.sort((a, b) => a.seq - b.seq);
  const { asked } = filed;
  for (
    let place = search(asked, (operation) => operation.invoked.at, from);
    place < asked.length;
    place += 1
  ) {
    const operation = asked[place];
    if (operation === undefined || operation.invoked.at > to) {
      break;
    }
    shown.push(operation);
  }

  return shown.map(({ invoked, completed, abandonedAt }) => {
    const answered = completed !== null && completed.at <= to ? completed : null;
    const endsAfter = completed !== null && completed.at > to;
    const asking = opText(invoked.op);
    // A write has one answer, so its label leaves it out.
    const label =
      answered === null || answered.result.kind === 'written'
        ? asking
        : `${asking}: ${resultText(answered.result)}`;
    return {
      client: invoked.client,
      name: name(invoked.client, servers),
      from: micros(Math.max(invoked.at, from)),
      to: endsAfter ? to : (answered?.at ?? null),
      label,
      startsBefore: invoked.at < from,
      endsAfter,
      openUntil: completed === null ? micros(Math.min(abandonedAt ?? knownUntil, to)) : null,
    };
  });
}

/** The notes from `from` to `to`, both included. */
function between(notes: readonly Noted[], from: Micros, to: Micros): Noted[] {
  const found: Noted[] = [];
  for (let place = search(notes, (note) => note.at, from); place < notes.length; place += 1) {
    const note = notes[place];
    if (note === undefined || note.at > to) {
      break;
    }
    found.push(note);
  }
  return found;
}

/**
 * A model of a trace that grows as its events arrive. A window of it is a picture: see
 * `picture` for what a picture holds.
 */
export function createPictureModel(servers: number): PictureModel {
  let trace: TraceEvent[] = [];
  let filed = nothingFiled(servers);

  const add = (events: readonly TraceEvent[]): void => {
    for (const event of events) {
      trace.push(event);
      file(filed, event, servers);
    }
  };

  return {
    add,
    keep(count) {
      if (count >= trace.length) {
        return;
      }
      // Rare (an action in the run's past), so the model is filed again from the start.
      const kept = trace.slice(0, Math.max(0, Math.floor(count)));
      trace = [];
      filed = nothingFiled(servers);
      add(kept);
    },
    events: () => trace.length,
    window(from, to, heartbeats) {
      const newest = trace.at(-1)?.at ?? from;
      const knownUntil = micros(Math.min(Math.max(newest, from), to));
      return {
        from,
        to,
        lanes: lanes(filed, servers, from, knownUntil),
        lines: lines(filed, from, to, heartbeats),
        bars: bars(filed, servers, from, to, knownUntil),
        marks: between(filed.marks, from, to),
        violations: between(filed.violations, from, to).map((note) => note.text),
        knownUntil,
      };
    },
    indexAt: (time) => search(trace, (event) => event.at, time),
  };
}

/**
 * The part of a trace between `from` and `to` (both included) as a picture. Server-to-server
 * heartbeats that carry no entries are left out unless `heartbeats` is true.
 *
 * A line belongs to the window if any part of it does, and its times are clamped to the window.
 * `startsBefore` and `endsAfter` say where a clamped line goes on past the window's edge; a line
 * whose end the trace never records (still on its way when the trace ends) ends after it. Its
 * true times are kept beside the clamped ones. Copies of a doubled message are paired with their
 * ends by arrival time.
 */
export function picture(trace: readonly TraceEvent[], servers: number, window: Window): Picture {
  const model = createPictureModel(servers);
  model.add(trace);
  return model.window(window.from, window.to, window.heartbeats);
}

/** A time to hundredths of a second, with a non-breaking space before its unit: 194771 is "0.19 s". */
function hundredths(time: number): string {
  const rounded = Math.round(time / HUNDREDTH);
  return `${String(Math.floor(rounded / 100))}.${String(rounded % 100).padStart(2, '0')}\u00a0s`;
}

/**
 * What the finding and the caption read of a run in which a leader was cut off: its trace, who
 * was cut off and when, the operations its clients asked, and the checker's answer for them. The
 * site's recorded run is one.
 */
export interface CutRun {
  readonly trace: readonly TraceEvent[];
  readonly oldLeader: NodeId;
  readonly cutAt: Micros;
  readonly operations: readonly Operation[];
  readonly linearizable: Linearizability;
}

/** A server's name: the leaders these sentences name are servers, n1, n2, .... */
export const called = (node: NodeId): string => `n${String(node + 1)}`;

/** The caption's sentence on a cut, for the still picture and the live one. */
export const cutOffWords = (node: NodeId, at: Micros): string =>
  `${called(node)} was cut off at ${hundredths(at)}.`;

/** The caption's sentence on who won the next term after a cut, and how many operations waited. */
export function electedWords(
  cutAt: Micros,
  won: { readonly node: NodeId; readonly at: Micros; readonly term: number },
  waited: number,
): string {
  const waiting =
    waited === 0
      ? ''
      : `; ${String(waited)} ${waited === 1 ? 'operation' : 'operations'} waited for a leader in between`;
  return `${hundredths(won.at - cutAt)} later ${called(won.node)} won term ${String(won.term)}${waiting}.`;
}

/** The election the cut caused: the old leader's last term as leader, and who first led a later one. */
function election(run: CutRun): { led: Role; won: Role } {
  const { trace, oldLeader, cutAt } = run;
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
  return { led, won };
}

/** Whether one order explains every answer, as a clause of the finding. */
function explained(linearizable: Linearizability): string {
  switch (linearizable.kind) {
    case 'linearizable':
      return 'every answer is explained by one order';
    case 'violation':
      return 'no one order explains every answer';
    case 'undecided':
      return 'whether one order explains every answer was not decided';
    default:
      return unreachable(linearizable);
  }
}

/**
 * The Lab's one finding, in one sentence: who took over and how soon after the cut, how many
 * operations were answered, whether one order explains every answer, and whether a rule was
 * broken.
 */
export function finding(run: CutRun): string {
  const { won } = election(run);
  const answered = run.operations.filter((operation) => operation.result !== null).length;
  const broken = [
    ...new Set(
      run.trace.flatMap((event) =>
        event.kind === 'violation' ? [invariantWords(event.invariant)] : [],
      ),
    ),
  ];
  const verdict =
    broken.length === 0
      ? 'no rule was broken'
      : `${broken.length === 1 ? 'a rule was' : `${String(broken.length)} rules were`} broken: ${broken.join(', ')}`;
  return `${called(won.node)} took over ${hundredths(won.at - run.cutAt)} after ${called(run.oldLeader)} was cut off; ${String(answered)} ${answered === 1 ? 'operation was' : 'operations were'} answered, ${explained(run.linearizable)}, and ${verdict}.`;
}

/**
 * What a window around the cut shows: when the leader was cut off, who won the next term and how
 * soon, and how many operations waited for a leader in between (asked before the new leader was
 * elected, and answered after it or never). The window must hold the cut and the election.
 */
export function caption(run: CutRun, window: { from: Micros; to: Micros }): string {
  const { won } = election(run);
  if (run.cutAt < window.from || won.at > window.to) {
    throw new Error('the window does not hold the cut and the election');
  }
  const waited = run.operations.filter(
    (operation) =>
      operation.invokedAt < won.at &&
      (operation.completedAt === null || operation.completedAt > won.at),
  ).length;
  return `${cutOffWords(run.oldLeader, run.cutAt)} ${electedWords(run.cutAt, won, waited)}`;
}
