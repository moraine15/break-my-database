import { assert } from '../engine/assert.ts';
import type { Fault } from '../engine/kernel/faults.ts';
import { MAX_EVENTS, MAX_RUN_MICROS } from '../engine/kernel/sim.ts';
import type { Micros, NodeId } from '../engine/kernel/units.ts';
import { decodeRunLink, encodeRunLink } from '../engine/record/link.ts';
import {
  CALM,
  CHAOS,
  checkDescription,
  createRun,
  ENGINE_VERSION,
  PLANTED_BUGS,
} from '../engine/run.ts';
import type { ClusterView, RunDescription, RunSnapshot, Verdict } from '../engine/run.ts';
import { createHunt, LAST_SEED } from '../engine/search/hunt.ts';
import type { Hunt } from '../engine/search/hunt.ts';
import { KNOWN_RUNS } from '../engine/search/known.ts';
import { createShrink } from '../engine/search/shrink.ts';
import type { Shrink } from '../engine/search/shrink.ts';
import { cleanDescription, cleanFault, isRecord, isWhole } from './incoming.ts';
import type { FromWorker, Speed, ToWorker } from './protocol.ts';

// Everything the Lab does with a run, as a plain synchronous object: the page's messages come in
// through `take`, which only keeps them, and `work` does what they ask and a slice, and says what
// to post back. Nothing here touches a browser: real time comes in only as the `elapsed` of
// `work`, so the tests drive it by hand and the worker (worker.ts) is a thin shell around it.
//
// One call to `work` stays within one slice's worth of time: it steps at most SLICE_EVENTS events
// (the messages' own stepping counted), or runs the checker, not both. A seek steps at most
// SNAPSHOT_EVERY events from its snapshot.
//
// Going back in time: the session keeps a snapshot every SNAPSHOT_EVERY events, restores the
// nearest one at or before the moment asked for and replays from it. The faults the session
// injected are kept with the event count they were injected at, and put in again when a replay
// reaches that count, so a replay from before one of them still has it. A fault injected in the
// past begins a new timeline: the faults and snapshots after it are dropped, and the page is told
// to forget the trace past it.
//
// A failure pauses a playing run at the failure's own moment: a slice stops on the event that
// breaks a rule, and a failure only the checker sees, noticed up to VERDICT_EVERY later, makes the
// session go back to the answer the checker's explanation ends with.
//
// A hunt runs beside the Lab's run, which stays as it was until the hunt has a smaller failing run
// to put in its place: each call of `work` is one slice of a seed or of a candidate of the shrink,
// or one judging of it.

export const SNAPSHOT_EVERY = 500;
export const SLICE_EVENTS = 2_000; // the most events one call to `work` steps

/** The least real time between two runs of the checker while playing, in milliseconds. */
export const VERDICT_EVERY = 250;
/** The most real time one call to `work` counts, in milliseconds: a long gap does not make the run leap. */
export const LONGEST_GAP = 250;
/** The least real time between two reports of a hunt's progress, in milliseconds. */
export const PROGRESS_EVERY = 250;
/** The most runs a hunt shrinks its failing run with. */
export const SHRINK_RUNS = 300;
/**
 * The most messages kept for the next `work`. A page that sends more in between loses the oldest
 * that only acts on the run; what replaces the run, ends its work or asks for an answer is kept.
 */
export const MOST_WAITING = 256;

export interface Session {
  /** A message from the page. What to send back comes out of `work`. */
  take(message: ToWorker): void;
  /** Does a slice of work: `elapsed` is real time since the last call, in milliseconds. Returns what to post, in order. */
  work(elapsed: number): readonly FromWorker[];
  /** True while there is something to do without a new message (playing, hunting, shrinking). */
  busy(): boolean;
  /** True while that work should not wait for the clock: hunting or shrinking, as fast as it goes. */
  hurried(): boolean;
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
const NOT_A_BEGINNING = 'a run begins at a whole number of events, from 0 to 60,000';
const NOT_REACHED = 'the run has not reached that moment';
const HUNTING = 'a hunt is under way';

/** A moment a new run is brought to before anything acts on it: a link's, or where a start asked it to begin. */
interface Goal {
  readonly events: number;
  /** What the run must give there; null when there is nothing to compare. */
  readonly fingerprint: number | null;
}

/** A fault the session injected, and the event count it went in at. */
interface Injected {
  readonly events: number;
  readonly fault: Fault;
}

/** A snapshot, its run's time, and how many of the session's injected faults the run held then. */
interface Kept {
  readonly snapshot: RunSnapshot;
  readonly now: Micros;
  readonly injected: number;
}

/** Where a failure shows: its time, and the trace entry that shows it there. */
interface Failing {
  readonly at: Micros;
  /** A broken rule's own entry, or the answer the checker's explanation ends with. */
  readonly shownBy: 'violation' | 'answer';
}

/**
 * Coming to rest at a failure noticed after its moment: back to the moment, the checker there,
 * and, if it does not see the failure there yet, back to where it was noticed. One step a call.
 */
interface Rest {
  readonly phase: 'back' | 'judge' | 'return';
  readonly failing: Failing;
  /** Where the failure was noticed, in events, and the verdict that noticed it. */
  readonly noticed: number;
  readonly verdict: Verdict;
}

/** A hunt under way: its seeds, then the shrinking of the one that failed. */
interface Search {
  readonly hunt: Hunt;
  /** Null until a seed fails. */
  readonly shrink: Shrink | null;
}

type Outcome = Extract<FromWorker, { kind: 'hunt-done' }>['outcome'];

/** The end of a hunt that ran nothing: it was not one, or it was cancelled before it began. */
const nothingTried = (outcome: Outcome): FromWorker => ({
  kind: 'hunt-done',
  outcome,
  tried: 0,
  undecided: 0,
  faults: null,
  failure: null,
});

type Opened = Extract<FromWorker, { kind: 'started' }>['opened'];
type Kind = ToWorker['kind'];

/** Messages that act on the run, and wait while it is brought to its moment or a failure is reached. */
const ACTS_ON_RUN: ReadonlySet<string> = new Set<Kind>([
  'play',
  'pause',
  'step',
  'seek',
  'inject',
  'cut-off-the-leader',
  'hunt',
]);
/** Messages that replace the run at once, whatever it is doing. */
const REPLACES_RUN: ReadonlySet<string> = new Set<Kind>(['start', 'known', 'open']);
/** Messages a full inbox keeps all the same. */
const NEVER_DROPPED: ReadonlySet<string> = new Set<Kind>([
  'cancel',
  'ping',
  'start',
  'known',
  'open',
]);

function isSpeed(value: unknown): value is Speed {
  return typeof value === 'string' && Object.hasOwn(RATES, value);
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

function failed(verdict: Verdict): boolean {
  return verdict.violations.length > 0 || verdict.linearizable.kind === 'violation';
}

/** Where a failed verdict's failure shows: the first broken rule, or the checker's explanation. */
function failingOf(verdict: Verdict): Failing | null {
  const [first] = verdict.violations;
  if (first !== undefined) {
    return { at: first.at, shownBy: 'violation' };
  }
  return verdict.explanation === null ? null : { at: verdict.explanation.at, shownBy: 'answer' };
}

export function createSession(): Session {
  let outbox: FromWorker[] = [];
  // Messages taken and not yet done, in the order they came.
  let inbox: ToWorker[] = [];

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
  let pageHolds = 0;

  let playing = false;
  let speed: Speed = 'twentieth';
  // While playing at a speed: the run's time to reach, in microseconds.
  let target = 0;
  let pausedBy: 'failure' | null = null;
  // Whether the session will pause the next time a failure shows on this timeline.
  let watching = true;
  // The run's time when this timeline began: a failure at or before it was there already, and is
  // never paused for, whichever call takes the timeline's first verdict.
  let began = 0;
  // A verdict is owed: the checker runs in the next call that has room for it.
  let verdictDue = false;
  // Real time since the last verdict, in milliseconds, and how many rules it said were broken.
  let sinceVerdict = 0;
  let shownViolations = 0;
  // A new run being brought to its moment, a slice at a time.
  let opening: Goal | null = null;
  // A failure being come to rest at.
  let rest: Rest | null = null;
  // A hunt under way, and the real time since its progress was last said, in milliseconds.
  let search: Search | null = null;
  let sinceProgress = 0;

  /** A timeline begins at the run's moment now: it pauses for a failure that comes after it. */
  function beginTimeline(): void {
    watching = true;
    began = run.now();
  }

  function post(message: FromWorker): void {
    outbox.push(message);
  }

  function keep(): void {
    snapshots.push({ snapshot: run.snapshot(), now: run.now(), injected: applied });
  }

  /** Puts back the session's faults that belong at this moment. At most MAX_INTERVENTIONS turns. */
  function applyDue(): void {
    for (
      let next = injected[applied];
      next !== undefined && next.events <= run.events();
      next = injected[applied]
    ) {
      assert(next.events === run.events(), 'an injected fault goes back in at its own moment');
      const result = run.inject(next.fault);
      assert(result.ok, 'an injected fault goes back in as it did the first time');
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

  function restoreTo(kept: Kept): void {
    run.restore(kept.snapshot);
    applied = kept.injected;
    applyDue();
  }

  /**
   * Puts the run at the moment after `events` events of this timeline (at most `reached`), and
   * says how many events that stepped: at most SNAPSHOT_EVERY, from a snapshot.
   */
  function goTo(events: number): number {
    const current = run.events();
    const base = Math.min(Math.floor(events / SNAPSHOT_EVERY), snapshots.length - 1);
    const kept = snapshots[base];
    // Forward from where the run is when no snapshot lies between; otherwise from the snapshot.
    if (kept !== undefined && (current > events || current < base * SNAPSHOT_EVERY)) {
      restoreTo(kept);
    }
    let stepped = 0;
    // MAX_EVENTS bounds it whatever happens.
    for (let turn = 0; turn < MAX_EVENTS && run.events() < events; turn += 1) {
      if (!stepOne()) {
        break;
      }
      stepped += 1;
    }
    return stepped;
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
      pageHolds = Math.max(pageHolds, trace.length);
    }
  }

  /** Whether the trace entries from `first` on hold the entry that shows this failure. */
  function shows(first: number, failing: Failing): boolean {
    const trace = run.trace();
    // The entries of one event: a handful.
    for (let place = first; place < trace.length; place += 1) {
      const entry = trace[place];
      if (entry?.at !== failing.at) {
        continue;
      }
      if (
        failing.shownBy === 'violation'
          ? entry.kind === 'violation'
          : entry.kind === 'completed' || entry.kind === 'invoked'
      ) {
        return true;
      }
    }
    return false;
  }

  /** The state and the cluster, then the verdict when there is one. */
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

  function noteVerdict(verdict: Verdict): void {
    sinceVerdict = 0;
    shownViolations = verdict.violations.length;
  }

  /**
   * The checker, in a call of its own. A failure it shows while watching pauses a playing run at
   * the failure's own moment; otherwise only the verdict is posted, unless the run has just ended.
   */
  function judge(): void {
    verdictDue = false;
    const verdict = run.verdict();
    noteVerdict(verdict);
    if (watching && failed(verdict)) {
      // Seen: once a timeline. One that was there when the timeline began is only posted.
      watching = false;
      const failing = failingOf(verdict);
      if (playing && (failing === null || failing.at > began)) {
        playing = false;
        if (failing !== null && run.now() > failing.at) {
          // Noticed after its moment: nothing is posted until the run rests there.
          rest = { phase: 'back', failing, noticed: run.events(), verdict };
          return;
        }
        pausedBy = 'failure';
        report(verdict);
        return;
      }
    }
    if (playing && run.finished()) {
      playing = false;
      report(verdict);
      return;
    }
    post({ kind: 'verdict', verdict });
  }

  /** Rests at the failure's moment and says so: state, cluster and verdict, all at that moment. */
  function restAtFailure(verdict: Verdict): void {
    rest = null;
    pausedBy = 'failure';
    noteVerdict(verdict);
    report(verdict);
  }

  /** One step of coming to rest at a failure, a call each: a restore and a replay, or the checker. */
  function restStep(going: Rest): void {
    switch (going.phase) {
      case 'back': {
        const { at } = going.failing;
        // The last snapshot from before the failure's time. At most one turn per snapshot.
        let base = snapshots.length - 1;
        while (base > 0 && (snapshots[base]?.now ?? 0) >= at) {
          base -= 1;
        }
        const kept = snapshots[base];
        if (kept !== undefined) {
          restoreTo(kept);
        }
        // To the event that shows the failure, or the first one past its time. From a snapshot
        // before the time, the next snapshot is at or past it: about SNAPSHOT_EVERY turns, and
        // twice that leaves room for the events of the instant itself.
        for (let turn = 0; turn < 2 * SNAPSHOT_EVERY && run.now() <= at; turn += 1) {
          const first = run.trace().length;
          if (!stepOne() || shows(first, going.failing)) {
            break;
          }
        }
        rest = { ...going, phase: 'judge' };
        return;
      }
      case 'judge': {
        const verdict = run.verdict();
        if (failed(verdict)) {
          restAtFailure(verdict);
        } else {
          // The checker needs a later answer to see it: back to where it was noticed.
          rest = { ...going, phase: 'return' };
        }
        return;
      }
      case 'return':
        goTo(going.noticed);
        restAtFailure(going.verdict);
        return;
      default:
    }
  }

  /** A new run of this description, paused at 0 events or on its way to its moment. */
  function begin(description: RunDescription, goal: Goal | null): void {
    run = createRun(description);
    snapshots = [];
    injected = [];
    applied = 0;
    reached = 0;
    pageHolds = 0;
    playing = false;
    pausedBy = null;
    beginTimeline();
    verdictDue = false;
    sinceVerdict = 0;
    shownViolations = 0;
    opening = goal;
    rest = null;
    search = null;
    keep();
  }

  /** A new run, paused at 0 events: it is said, with its first trace, state, cluster and verdict. */
  function startFresh(description: RunDescription, opened: Opened, reason: string | null): void {
    begin(description, null);
    post({ kind: 'started', description: run.description(), opened, reason });
    postTrace(0);
    report(null);
    // The checker here finds nothing in a run of no events; a run known to fail does not pause
    // for a failure it shows already.
    verdictDue = true;
  }

  function start(asked: unknown, events: unknown = 0): void {
    const description = cleanDescription(asked);
    if (description === null) {
      startFresh(FALLBACK, 'fresh', 'that is not a run this database knows');
      return;
    }
    const checked = checkDescription(description);
    if (!checked.ok) {
      startFresh(FALLBACK, 'fresh', checked.reason);
      return;
    }
    if (!isWhole(events) || events > MAX_EVENTS) {
      startFresh(description, 'fresh', NOT_A_BEGINNING);
      return;
    }
    const version = description.engineVersion;
    const reason =
      version === ENGINE_VERSION
        ? null
        : `this run was described for engine version ${String(version)}; it runs on version ${String(ENGINE_VERSION)}`;
    if (events === 0) {
      startFresh(description, 'fresh', reason);
      return;
    }
    begin(description, { events, fingerprint: null });
    post({ kind: 'started', description: run.description(), opened: 'fresh', reason });
    postTrace(0);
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
    post({ kind: 'started', description: run.description(), opened: 'link', reason: null });
    postTrace(0);
  }

  /** A slice of the way to a new run's moment, posted as it goes; at a link's moment, says how it went. */
  function continueOpening(goal: Goal, most: number): void {
    const first = run.trace().length;
    for (let turn = 0; turn < most && run.events() < goal.events; turn += 1) {
      if (!stepOne()) {
        break;
      }
    }
    postTrace(first);
    if (run.events() < goal.events && !run.finished()) {
      report(null);
      return;
    }
    opening = null;
    if (goal.fingerprint !== null) {
      const matches = run.events() === goal.events && run.fingerprint() === goal.fingerprint;
      post({ kind: 'replayed', matches });
    }
    // The page said where to stop, so nothing paused on the way. The timeline begins here: a
    // failure the run shows already has been seen.
    beginTimeline();
    report(null);
    verdictDue = true;
  }

  /**
   * A message that will not be done after all. A hunt is always answered, since whoever asked for
   * it waits for its end; nothing waits for the others.
   */
  function answerDropped(message: ToWorker): void {
    if (message.kind === 'hunt') {
      post(nothingTried('cancelled'));
    }
  }

  /** Stops the hunt, or a new run on the way to its moment and any hunt that waits for it. */
  function cancel(): void {
    if (search !== null) {
      endHunt(search, 'cancelled');
      return;
    }
    for (const message of inbox) {
      answerDropped(message);
    }
    inbox = inbox.filter((message) => message.kind !== 'hunt');
    if (opening === null) {
      return;
    }
    // A replay that was stopped is not a mismatch: no `replayed` is posted for it. The run stays
    // paused where the replay got to, and a timeline begins there.
    opening = null;
    beginTimeline();
    report(null);
    verdictDue = true;
  }

  function postProgress(going: Search): void {
    sinceProgress = 0;
    const best = going.shrink?.best() ?? null;
    post({
      kind: 'hunt-progress',
      phase: best === null ? 'hunting' : 'shrinking',
      tried: going.hunt.tried(),
      undecided: going.hunt.undecided(),
      runs: best?.runs ?? 0,
      faults: best?.faults ?? null,
    });
  }

  /** Ends the hunt and says how; with a run found, how many faults it has and how it fails. */
  function endHunt({ hunt, shrink }: Search, outcome: Outcome): void {
    search = null;
    const best = shrink?.best() ?? null;
    post({
      kind: 'hunt-done',
      outcome,
      tried: hunt.tried(),
      undecided: hunt.undecided(),
      faults: best?.faults ?? null,
      failure: best?.failure ?? null,
    });
  }

  function startHunt(asked: { bug: unknown; from: unknown; seeds: unknown }): void {
    const { from, seeds } = asked;
    const bug = asked.bug === null ? null : PLANTED_BUGS.find((name) => name === asked.bug);
    if (
      bug === undefined ||
      !isWhole(from) ||
      !isWhole(seeds) ||
      seeds < 1 ||
      from > LAST_SEED ||
      seeds > LAST_SEED - from + 1
    ) {
      post(nothingTried('nothing'));
      return;
    }
    pause();
    search = { hunt: createHunt({ plantedBug: bug, chaos: CHAOS, from, seeds }), shrink: null };
    postProgress(search);
  }

  /** One slice of the hunt or one judging; or its next phase, or its end. */
  function searchSlice(going: Search, most: number): void {
    const { hunt, shrink } = going;
    if (shrink === null) {
      hunt.advance(most);
      const found = hunt.found();
      if (found !== undefined) {
        const { description, failure } = found;
        search = { hunt, shrink: createShrink(description, failure, SHRINK_RUNS) };
        postProgress(search);
        return;
      }
      if (hunt.done()) {
        endHunt(going, 'nothing');
        return;
      }
    } else if (shrink.done()) {
      // In a call of its own: the smallest run takes the place of the Lab's, and the hunt is over.
      startFresh(shrink.best().description, 'hunt', null);
      endHunt(going, 'found');
      return;
    } else {
      shrink.advance(most);
    }
    if (sinceProgress >= PROGRESS_EVERY) {
      postProgress(going);
    }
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
    report(null);
    verdictDue = true;
  }

  function step(): number {
    if (run.finished()) {
      return 0;
    }
    playing = false;
    pausedBy = null;
    const first = run.trace().length;
    stepOne();
    postTrace(first);
    report(null);
    verdictDue = true;
    return 1;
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

  function seek(asked: unknown): number {
    const events = moment(asked);
    if (events === null) {
      return 0;
    }
    const stepped = goTo(events);
    playing = false;
    pausedBy = null;
    report(null);
    verdictDue = true;
    return stepped;
  }

  function inject(asked: unknown, atEvents: unknown): number {
    const fault = cleanFault(asked);
    if (fault === null) {
      post({ kind: 'refused', what: 'fault', reason: NOT_A_FAULT });
      return 0;
    }
    const events = moment(atEvents ?? run.events());
    if (events === null) {
      return 0;
    }
    const moved = events !== run.events();
    let stepped = 0;
    if (moved) {
      stepped = goTo(events);
      playing = false;
      pausedBy = null;
    }
    const result = run.inject(fault);
    if (!result.ok) {
      post({ kind: 'refused', what: 'fault', reason: result.reason });
      if (moved) {
        report(null);
        verdictDue = true;
      }
      return stepped;
    }
    const past = events < reached;
    // The faults after this moment belong to the old future, and so do the snapshots.
    injected = injected.slice(0, applied);
    injected.push({ events, fault });
    applied = injected.length;
    snapshots = snapshots.slice(0, Math.floor(events / SNAPSHOT_EVERY) + 1);
    reached = events;
    const traced = run.trace().length;
    // A change of the past drops the page's later trace by contract, whatever the trace's length.
    if (past || pageHolds > traced) {
      post({ kind: 'kept', events: traced });
      pageHolds = traced;
    }
    // The run changed: it no longer rests where a failure paused it.
    pausedBy = null;
    if (past) {
      // A new timeline, from this moment: it pauses at its first failure after it.
      beginTimeline();
    }
    report(null);
    if (moved || past) {
      verdictDue = true;
    }
    return stepped;
  }

  function cutOffTheLeader(): number {
    const leader = leaderOf(run.cluster());
    if (leader === null) {
      post({ kind: 'refused', what: 'fault', reason: NO_LEADER });
      return 0;
    }
    return inject({ kind: 'isolate', node: leader }, null);
  }

  /**
   * A slice of play: events until the run's time reaches the target, `most` of them at most, or
   * the event that breaks a rule while the session watches for a failure.
   */
  function playSlice(most: number): void {
    const first = run.trace().length;
    for (let turn = 0; turn < most && run.now() < target; turn += 1) {
      const before = run.trace().length;
      if (!stepOne()) {
        break;
      }
      if (watching && run.violations().length > 0 && hasViolation(before)) {
        break;
      }
    }
    postTrace(first);
    if (
      run.finished() ||
      sinceVerdict >= VERDICT_EVERY ||
      run.violations().length !== shownViolations
    ) {
      verdictDue = true;
    }
    report(null);
  }

  /** Whether the trace entries from `first` on hold a broken rule: the entries of one event. */
  function hasViolation(first: number): boolean {
    const trace = run.trace();
    for (let place = first; place < trace.length; place += 1) {
      if (trace[place]?.kind === 'violation') {
        return true;
      }
    }
    return false;
  }

  /**
   * What a message that acts on the run gets while a hunt is under way: a refusal for a seek and a
   * fault, whose asker waits for an answer, and nothing for the rest.
   */
  function whileHunting(kind: Kind): void {
    if (kind === 'seek') {
      post({ kind: 'refused', what: 'seek', reason: HUNTING });
    } else if (kind === 'inject' || kind === 'cut-off-the-leader') {
      post({ kind: 'refused', what: 'fault', reason: HUNTING });
    }
  }

  /** Does what one message asks; says how many events that stepped. */
  function handle(message: ToWorker): number {
    if (search !== null) {
      if (ACTS_ON_RUN.has(message.kind)) {
        whileHunting(message.kind);
        return 0;
      }
      if (REPLACES_RUN.has(message.kind)) {
        endHunt(search, 'cancelled');
      }
    }
    switch (message.kind) {
      case 'start':
        start(message.description, message.events);
        return 0;
      case 'known':
        known(message.plantedBug);
        return 0;
      case 'open':
        openLink(message.link);
        return 0;
      case 'ping':
        post({ kind: 'pong', id: message.id });
        return 0;
      case 'cancel':
        cancel();
        return 0;
      case 'play':
        play(message.speed);
        return 0;
      case 'pause':
        pause();
        return 0;
      case 'step':
        return step();
      case 'seek':
        return seek(message.events);
      case 'inject':
        return inject(message.fault, message.atEvents);
      case 'cut-off-the-leader':
        return cutOffTheLeader();
      case 'hunt':
        startHunt({ bug: message.plantedBug, from: message.from, seeds: message.seeds });
        return 0;
      default:
        // Anything else is not a message.
        return 0;
    }
  }

  /**
   * Does the messages taken since the last call, in order, and says how many events they stepped:
   * SLICE_EVENTS at most, since one message steps at most SNAPSHOT_EVERY. While a new run is
   * brought to its moment or a failure is reached, or when another message could step past a slice,
   * a message that acts on the run waits, and so does every one of its kind after it, so they are
   * still done in the order they came. A turn for each message kept.
   */
  function takeInbox(): number {
    const taken = inbox;
    inbox = [];
    let stepped = 0;
    let waiting = false;
    for (const message of taken) {
      const full = stepped > SLICE_EVENTS - SNAPSHOT_EVERY;
      if (ACTS_ON_RUN.has(message.kind) && (waiting || full || opening !== null || rest !== null)) {
        inbox.push(message);
        waiting = true;
        continue;
      }
      if (REPLACES_RUN.has(message.kind)) {
        // What waited was for the run this one replaces.
        for (const dropped of inbox) {
          answerDropped(dropped);
        }
        inbox = [];
        waiting = false;
      }
      stepped += handle(message);
    }
    return stepped;
  }

  // The fallback run is there before any message, so every message has a run to act on.
  keep();

  return {
    take(message) {
      if (!isRecord(message)) {
        return;
      }
      // Seeks in a row, as from a dragged slider, come to the last one.
      if (message.kind === 'seek' && inbox.at(-1)?.kind === 'seek') {
        inbox[inbox.length - 1] = message;
        return;
      }
      if (inbox.length >= MOST_WAITING) {
        const oldest = inbox.findIndex(({ kind }) => !NEVER_DROPPED.has(kind));
        if (oldest !== -1) {
          for (const dropped of inbox.splice(oldest, 1)) {
            answerDropped(dropped);
          }
        } else if (!NEVER_DROPPED.has(message.kind)) {
          answerDropped(message);
          return;
        }
      }
      inbox.push(message);
    },
    work(elapsed) {
      const gap = Number.isFinite(elapsed) ? Math.min(Math.max(elapsed, 0), LONGEST_GAP) : 0;
      const stepped = takeInbox();
      if (playing) {
        // At full speed the target is the run's end; 0 ms times no limit would be no number.
        const rate = RATES[speed];
        target =
          rate === Number.POSITIVE_INFINITY
            ? MAX_RUN_MICROS
            : Math.min(target + gap * rate, MAX_RUN_MICROS);
        sinceVerdict += gap;
      }
      sinceProgress += gap;
      // One of these at most: a step of coming to rest, the checker, or a slice (of the way to a new
      // run's moment, a hunt or play). The checker and the rest's steps each have a call of their
      // own; a single step leaves room for the checker.
      if (rest !== null) {
        if (stepped === 0) {
          restStep(rest);
        }
      } else if (verdictDue) {
        if (stepped <= 1) {
          judge();
        }
      } else if (opening !== null) {
        continueOpening(opening, SLICE_EVENTS - stepped);
      } else if (search !== null) {
        searchSlice(search, SLICE_EVENTS - stepped);
      } else if (playing) {
        playSlice(SLICE_EVENTS - stepped);
      }
      const out = outbox;
      outbox = [];
      return out;
    },
    busy: () =>
      playing ||
      verdictDue ||
      opening !== null ||
      rest !== null ||
      search !== null ||
      inbox.length > 0,
    hurried: () => search !== null,
  };
}
