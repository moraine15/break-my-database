import type { Fault } from '../engine/kernel/faults.ts';
import { MAX_EVENTS, MAX_INTERVENTIONS, MAX_RUN_MICROS } from '../engine/kernel/sim.ts';
import { MAX_NODES } from '../engine/kernel/units.ts';
import type { NodeId } from '../engine/kernel/units.ts';
import { decodeRunLink, encodeRunLink } from '../engine/record/link.ts';
import type { RunLink } from '../engine/record/link.ts';
import { CALM, checkDescription, createRun, ENGINE_VERSION, PLANTED_BUGS } from '../engine/run.ts';
import type { ClusterView, RunDescription, RunSnapshot, Verdict } from '../engine/run.ts';
import { KNOWN_RUNS } from '../engine/search/known.ts';
import type { FromWorker, Speed, ToWorker } from './protocol.ts';

// Everything the Lab does with a run, as a plain synchronous object: the page's messages come in
// through `take`, and `work` does a slice and says what to post back. Nothing here touches a
// browser: real time comes in only as the `elapsed` of `work`, so the tests drive it by hand and
// the worker (worker.ts) is a thin shell around it.
//
// Going back in time: the session keeps a snapshot every SNAPSHOT_EVERY events, restores the
// nearest one at or before the moment asked for and replays from it. The faults the session
// injected are kept with the event count they were injected at, and put in again when a replay
// reaches that count, so a replay from before one of them still has it. A fault injected in the
// past begins a new timeline: the faults and snapshots after it are dropped, and the page is told
// to forget the trace past it.

export const SNAPSHOT_EVERY = 500;
export const SLICE_EVENTS = 2_000; // the most events one call to `work` steps

/** The least real time between two runs of the checker while playing, in milliseconds. */
export const VERDICT_EVERY = 250;
/** The most real time one call to `work` counts, in milliseconds: a long gap does not make the run leap. */
export const LONGEST_GAP = 250;

export interface Session {
  /** A message from the page. What to send back comes out of `work`. */
  take(message: ToWorker): void;
  /** Does a slice of work: `elapsed` is real time since the last call, in milliseconds. Returns what to post, in order. */
  work(elapsed: number): readonly FromWorker[];
  /** True while there is something to do without a new message (playing, hunting, shrinking). */
  busy(): boolean;
}

/** Microseconds of the run per millisecond of real time. */
const RATES: Readonly<Record<Speed, number>> = {
  fiftieth: 20,
  twentieth: 50,
  fifth: 200,
  real: 1_000,
  full: Number.POSITIVE_INFINITY,
};

/** What runs when nothing else can: seed 0-1, calm, no bug. The page replaces it with a random seed. */
const FALLBACK: RunDescription = {
  engineVersion: ENGINE_VERSION,
  plantedBug: null,
  chaos: CALM,
  seed: { high: 0, low: 1 },
  interventions: [],
};

const NO_LEADER = 'no server leads right now';
const NOT_A_FAULT = 'that is not a fault this database knows';
const NOT_A_MOMENT = 'a moment is a whole number of events from 0';
const NOT_REACHED = 'the run has not reached that moment';
const DIFFERS =
  'the run went differently here than where the link was made, so the engine has changed since';

/** A fault the session injected, and the event count it went in at. */
interface Injected {
  readonly events: number;
  readonly fault: Fault;
}

/** A snapshot, and how many of the session's injected faults the run held when it was taken. */
interface Kept {
  readonly snapshot: RunSnapshot;
  readonly injected: number;
}

type Opened = Extract<FromWorker, { kind: 'started' }>['opened'];

// Checks of what comes from the page. Its messages are typed, but the session answers anything
// without throwing, so a fault or a description is looked at before the engine sees it.

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null;
}

/** A whole number from 0; the kernel's own checks say whether it is in range. */
function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSpeed(value: unknown): value is Speed {
  return typeof value === 'string' && Object.hasOwn(RATES, value);
}

/** The shape of a fault; `checkFault`, through `Run.inject`, says whether it can happen. */
function isFault(value: unknown): value is Fault {
  if (!isRecord(value)) {
    return false;
  }
  switch (value.kind) {
    case 'cut-link':
      return isWhole(value.a) && isWhole(value.b);
    case 'slow-link':
      return isWhole(value.a) && isWhole(value.b) && isWhole(value.extraMicros);
    case 'isolate':
    case 'crash':
    case 'restart':
      return isWhole(value.node);
    case 'pause':
      return isWhole(value.node) && isWhole(value.forMicros);
    case 'clock-rate':
      return isWhole(value.node) && isWhole(value.partsPerMillion);
    case 'partition': {
      const side = value.side;
      // A side names each server once, so it is no longer than the most nodes a run has.
      return Array.isArray(side) && side.length <= MAX_NODES && side.every(isWhole);
    }
    case 'heal-all':
      return true;
    default:
      return false;
  }
}

/** The shape of a description; `checkDescription` says whether it can run. */
function isDescription(value: unknown): value is RunDescription {
  if (!isRecord(value)) {
    return false;
  }
  const { seed, interventions } = value;
  return (
    isRecord(seed) &&
    Array.isArray(interventions) &&
    // checkDescription refuses a longer list; this bounds the loop below first.
    interventions.length <= MAX_INTERVENTIONS + 1 &&
    interventions.every(
      (intervention: unknown) => isRecord(intervention) && isFault(intervention.fault),
    )
  );
}

function leaderOf(cluster: ClusterView): NodeId | null {
  // Five servers: the one that leads the highest term.
  let leader: { readonly node: NodeId; readonly term: number } | null = null;
  for (const server of cluster) {
    if (server.state === 'leader' && (leader === null || server.term > leader.term)) {
      leader = { node: server.node, term: server.term };
    }
  }
  return leader === null ? null : leader.node;
}

/** A copy of a fault from the page, so a later change to the page's object changes nothing here. */
function own(fault: Fault): Fault {
  return fault.kind === 'partition' ? { ...fault, side: fault.side.slice() } : { ...fault };
}

function failed(verdict: Verdict): boolean {
  return verdict.violations.length > 0 || verdict.linearizable.kind === 'violation';
}

export function createSession(): Session {
  let outbox: FromWorker[] = [];

  let run = createRun(FALLBACK);
  // By event count over SNAPSHOT_EVERY: the snapshot taken when the run had made that many.
  let snapshots: Kept[] = [];
  // The faults this session injected on the current timeline, in the order of their event counts.
  let injected: Injected[] = [];
  // How many of them the run holds now.
  let applied = 0;
  // The furthest moment of this timeline, in events: a seek goes no further.
  let reached = 0;
  // How many trace events the page holds.
  let held = 0;

  let playing = false;
  let speed: Speed = 'twentieth';
  // While playing at a speed: the run's time to reach, in microseconds.
  let target = 0;
  let pausedBy: 'failure' | null = null;
  // Whether the session will pause the next time a failure shows on this timeline.
  let watching = true;
  // Real time since the last verdict, in milliseconds, and how many rules it said were broken.
  let sinceVerdict = 0;
  let shownViolations = 0;
  // A link being replayed to its moment, a slice at a time.
  let opening: RunLink | null = null;

  function post(message: FromWorker): void {
    outbox.push(message);
  }

  function keep(): void {
    snapshots.push({ snapshot: run.snapshot(), injected: applied });
  }

  /** The session's faults that belong at this moment and are not in the run yet. At most MAX_INTERVENTIONS turns. */
  function applyDue(): void {
    for (let next = injected[applied]; next?.events === run.events(); next = injected[applied]) {
      // It went in at this very moment before, so it goes in again.
      run.inject(next.fault);
      applied += 1;
    }
  }

  /** One event, and what the session keeps about it. False when the run is over. */
  function stepOne(): boolean {
    if (!run.step()) {
      return false;
    }
    applyDue();
    const events = run.events();
    if (events % SNAPSHOT_EVERY === 0 && snapshots.length === events / SNAPSHOT_EVERY) {
      keep();
    }
    reached = Math.max(reached, events);
    return true;
  }

  /** Puts the run at the moment after `events` events of this timeline; `events` is at most `reached`. */
  function goTo(events: number): void {
    const current = run.events();
    const base = Math.min(Math.floor(events / SNAPSHOT_EVERY), snapshots.length - 1);
    const kept = snapshots[base];
    // Forward from where the run is when no snapshot lies between; otherwise from the snapshot.
    if (kept !== undefined && (current > events || current < base * SNAPSHOT_EVERY)) {
      run.restore(kept.snapshot);
      applied = kept.injected;
      applyDue();
    }
    // At most SNAPSHOT_EVERY turns from a snapshot; MAX_EVENTS bounds it whatever happens.
    for (let turn = 0; turn < MAX_EVENTS && run.events() < events; turn += 1) {
      if (!stepOne()) {
        return;
      }
    }
  }

  function link(): string {
    return encodeRunLink({
      description: run.description(),
      events: run.events(),
      fingerprint: run.fingerprint(),
    });
  }

  /** The trace events from `first` on, as one batch, if there are any. */
  function postTrace(first: number): void {
    const trace = run.trace();
    if (trace.length > first) {
      post({ kind: 'trace-batch', first, events: trace.slice(first) });
      held = Math.max(held, trace.length);
    }
  }

  /** Runs the checker. A failure seen while watching pauses a run that plays, once a timeline. */
  function judge(): Verdict {
    const verdict = run.verdict();
    sinceVerdict = 0;
    shownViolations = verdict.violations.length;
    if (watching && failed(verdict)) {
      watching = false;
      if (playing) {
        playing = false;
        pausedBy = 'failure';
      }
    }
    return verdict;
  }

  /** The state, the cluster and, when there is one, the verdict, in that order. */
  function report(verdict: Verdict | null): void {
    const cluster = run.cluster();
    post({
      kind: 'state',
      now: run.now(),
      events: run.events(),
      traced: run.trace().length,
      playing,
      speed,
      ending: run.ending() ?? null,
      link: link(),
      leader: leaderOf(cluster),
      pausedBy,
    });
    post({ kind: 'cluster', cluster });
    if (verdict !== null) {
      post({ kind: 'verdict', verdict });
    }
  }

  /** A new run of this description, paused at 0 events or, for a link, on its way to its moment. */
  function begin(description: RunDescription, toLink: RunLink | null): void {
    run = createRun(description);
    snapshots = [];
    injected = [];
    applied = 0;
    reached = 0;
    held = 0;
    playing = false;
    pausedBy = null;
    sinceVerdict = 0;
    opening = toLink;
    keep();
  }

  /** Says the run has started, gives the page its trace so far and the run as it stands. */
  function announce(opened: Opened, reason: string | null): void {
    post({ kind: 'started', description: run.description(), opened, reason });
    postTrace(0);
    // A run opened at a moment past its first failure does not pause for it.
    watching = true;
    report(judge());
  }

  function startFresh(description: RunDescription, opened: Opened, reason: string | null): void {
    begin(description, null);
    announce(opened, reason);
  }

  function start(description: unknown): void {
    if (!isDescription(description)) {
      startFresh(FALLBACK, 'fresh', 'that is not a run this database knows');
      return;
    }
    const checked = checkDescription(description);
    if (checked.ok) {
      startFresh(description, 'fresh', null);
    } else {
      startFresh(FALLBACK, 'fresh', checked.reason);
    }
  }

  function known(plantedBug: unknown): void {
    const bug = PLANTED_BUGS.find((name) => name === plantedBug);
    if (bug === undefined) {
      startFresh(FALLBACK, 'fresh', 'no such planted bug');
      return;
    }
    startFresh(KNOWN_RUNS[bug].description, 'known', null);
  }

  function openLink(text: unknown): void {
    if (typeof text !== 'string') {
      startFresh(FALLBACK, 'link-damaged', 'a link is text');
      return;
    }
    const decoded = decodeRunLink(text);
    if (!decoded.ok) {
      startFresh(FALLBACK, 'link-damaged', decoded.reason);
      return;
    }
    // The decoder checks the description; this is the gate the engine asks for, all the same.
    const checked = checkDescription(decoded.link.description);
    if (!checked.ok) {
      startFresh(FALLBACK, 'link-damaged', checked.reason);
      return;
    }
    begin(decoded.link.description, decoded.link);
  }

  /** A slice of the replay to a link's moment; at the moment, says how it went. */
  function continueOpening(goal: RunLink): void {
    for (let turn = 0; turn < SLICE_EVENTS && run.events() < goal.events; turn += 1) {
      if (!stepOne()) {
        break;
      }
    }
    if (run.events() < goal.events && !run.finished()) {
      return;
    }
    opening = null;
    const same = run.events() === goal.events && run.fingerprint() === goal.fingerprint;
    announce(same ? 'link' : 'link-differs', same ? null : DIFFERS);
  }

  function play(asked: unknown): void {
    if (!isSpeed(asked) || run.finished()) {
      return;
    }
    playing = true;
    speed = asked;
    target = run.now();
    pausedBy = null;
    report(null);
  }

  function pause(): void {
    if (!playing) {
      return;
    }
    playing = false;
    report(judge());
  }

  function step(): void {
    if (run.finished()) {
      return;
    }
    playing = false;
    pausedBy = null;
    const first = run.trace().length;
    stepOne();
    postTrace(first);
    report(judge());
  }

  /** A moment of this timeline the run can go to, or null after saying why not. */
  function moment(events: unknown): number | null {
    if (!isWhole(events)) {
      post({ kind: 'refused', what: 'seek', reason: NOT_A_MOMENT });
      return null;
    }
    if (events > reached) {
      post({ kind: 'refused', what: 'seek', reason: NOT_REACHED });
      return null;
    }
    return events;
  }

  function seek(asked: unknown): void {
    const events = moment(asked);
    if (events === null) {
      return;
    }
    goTo(events);
    playing = false;
    pausedBy = null;
    report(judge());
  }

  function inject(fault: unknown, atEvents: unknown): void {
    if (!isFault(fault)) {
      post({ kind: 'refused', what: 'fault', reason: NOT_A_FAULT });
      return;
    }
    const events = moment(atEvents ?? run.events());
    if (events === null) {
      return;
    }
    const moved = events !== run.events();
    if (moved) {
      goTo(events);
      playing = false;
      pausedBy = null;
    }
    const result = run.inject(fault);
    if (!result.ok) {
      post({ kind: 'refused', what: 'fault', reason: result.reason });
      if (moved) {
        report(judge());
      }
      return;
    }
    const past = events < reached;
    // The faults after this moment belong to the old future, and so do the snapshots.
    injected = injected.slice(0, applied);
    injected.push({ events, fault: own(fault) });
    applied = injected.length;
    snapshots = snapshots.slice(0, Math.floor(events / SNAPSHOT_EVERY) + 1);
    reached = events;
    const traced = run.trace().length;
    if (held > traced) {
      post({ kind: 'kept', events: traced });
      held = traced;
    }
    if (past) {
      // A new timeline: it pauses at its first failure, unless the run has failed already.
      watching = true;
      pausedBy = null;
    }
    report(judge());
  }

  function cutOffTheLeader(): void {
    const leader = leaderOf(run.cluster());
    if (leader === null) {
      post({ kind: 'refused', what: 'fault', reason: NO_LEADER });
      return;
    }
    inject({ kind: 'isolate', node: leader }, null);
  }

  /** A slice of play: events until the run's time reaches the target, or a slice's worth. */
  function playSlice(elapsed: number): void {
    const first = run.trace().length;
    // At full speed the target is the run's end; 0 ms times no limit would be no number at all.
    const rate = RATES[speed];
    target =
      rate === Number.POSITIVE_INFINITY
        ? MAX_RUN_MICROS
        : Math.min(target + elapsed * rate, MAX_RUN_MICROS);
    for (let turn = 0; turn < SLICE_EVENTS && run.now() < target; turn += 1) {
      if (!stepOne()) {
        break;
      }
    }
    postTrace(first);
    sinceVerdict += elapsed;
    const ended = run.finished();
    const due =
      ended || sinceVerdict >= VERDICT_EVERY || run.violations().length !== shownViolations;
    // judge() may pause the run, so it comes before the state that says so. A failure first seen
    // at the run's end still says the run failed.
    const verdict = due ? judge() : null;
    if (ended) {
      playing = false;
    }
    report(verdict);
  }

  function handle(message: ToWorker): void {
    switch (message.kind) {
      case 'start':
        start(message.description);
        return;
      case 'known':
        known(message.plantedBug);
        return;
      case 'open':
        openLink(message.link);
        return;
      case 'ping':
        post({ kind: 'pong', id: message.id });
        return;
      default:
    }
    // While a link is replayed to its moment, the page has no run to act on yet.
    if (opening !== null) {
      return;
    }
    switch (message.kind) {
      case 'play':
        play(message.speed);
        return;
      case 'pause':
        pause();
        return;
      case 'step':
        step();
        return;
      case 'seek':
        seek(message.events);
        return;
      case 'inject':
        inject(message.fault, message.atEvents);
        return;
      case 'cut-off-the-leader':
        cutOffTheLeader();
        return;
      case 'hunt':
        // Task 8 replaces this with the hunt and the shrink.
        post({ kind: 'hunt-done', found: false, tried: 0, faults: 0, sentence: null });
        return;
      default:
      // `cancel` has nothing to cancel until there is a hunt; anything else is not a message.
    }
  }

  // The fallback run is there before any message, so every message has a run to act on.
  keep();

  return {
    take(message) {
      if (isRecord(message)) {
        handle(message);
      }
    },
    work(elapsed) {
      const gap = Number.isFinite(elapsed) ? Math.min(Math.max(elapsed, 0), LONGEST_GAP) : 0;
      if (opening !== null) {
        continueOpening(opening);
      } else if (playing) {
        playSlice(gap);
      }
      const out = outbox;
      outbox = [];
      return out;
    },
    busy: () => playing || opening !== null,
  };
}
