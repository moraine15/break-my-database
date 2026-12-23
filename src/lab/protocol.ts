import type { Fault } from '../engine/kernel/faults.ts';
import type { Micros, NodeId } from '../engine/kernel/units.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import type { ClusterView, PlantedBug, RunDescription, Verdict } from '../engine/run.ts';
import type { Failure } from '../engine/search/hunt.ts';

// The messages between the Lab's page and the worker that runs the database. Plain data only:
// everything here can be posted from one to the other.
//
// The page keeps every trace event it is sent, by index, and draws from them:
// - `started`: forget the trace you hold, a new run begins. Its description is the one this
//   engine runs: a description is always run by this engine, so it carries this engine's version
//   whatever was asked. What cannot be run as asked gives a run that can: seed 0-1, or the run asked
//   for from its start.
// - `trace-batch`: the trace entries from index `first` on. A batch whose `first` is below what the
//   page holds repeats entries it has (the run went back and is playing on through the same
//   events): the page keeps what it has and adds only what is past its end. A batch never starts
//   past the page's end, and never holds more than one slice's worth of the run.
// - `kept`: the run's past changed: forget the trace entries from this index on.
//
// While a run plays, `state` and `cluster` come only when an event was stepped or the run ended: a
// tick too short for an event posts nothing, since the run stands where the page knows it to.
//
// The order of what comes, for what takes more than one call:
// - Opening a link: `started` (opened 'link'), with the run's first entries as a batch; then, for
//   each slice of the replay but the last, a `trace-batch`, a `state` (not playing) and a `cluster`;
//   the last slice posts its `trace-batch`, `replayed`, and then `state` and `cluster` at the link's
//   moment; then comes the `verdict`. A `cancel` stops the replay where it is: `state` and
//   `cluster` there, then `verdict`, and no `replayed`.
// - A start some way into the run (`events` over 0) goes there as a link does, and in the same
// order,
//   with `started` (opened 'fresh') and no `replayed`: there is no fingerprint to compare. What acts
//   on the run waits until it is there, so the page may send `play` at once.
// - The end of a run: the slice that reaches it posts its `trace-batch`, a `state` with `ending` set
//   (still playing) and a `cluster`; then come `state` (playing: false, `ending` set), `cluster` and
//   `verdict` in one call. Every later `state` at that moment has `ending` set too.
// - A failure's pause: the slice that ends at the failure, or that notices it, posts its
//   `trace-batch`, `state` (still playing) and `cluster`; the calls after it may post nothing while
//   the session goes back to the failure's own moment; then come `state` (playing: false,
//   pausedBy: 'failure'), `cluster` and `verdict`, all three at that moment, in one call.
// - A hunt: `hunt-progress` (hunting), said when it begins and again as it goes; when a seed fails,
//   `hunt-progress` (shrinking), said the same way; then, in one call, the smallest run as any new
//   run: `started` (opened 'hunt'), its first `trace-batch`, `state` and `cluster`; then `hunt-done`
//   ('found'), and the run's `verdict` in a later call. A hunt that finds nothing ends with
//   `hunt-done` ('nothing') alone. A hunt that comes while the run plays pauses it first: a `state`
//   and a `cluster`, and a `verdict` before the hunt goes on. `cancel` ends the hunt with
//   `hunt-done` ('cancelled') and nothing else: the run is where it was, paused. `start`, `known`
//   and `open` end it the same way, and then `started` comes, in the same call. Until a hunt ends,
//   `seek`, `inject` and `cut-off-the-leader` are `refused`, and `play`, `pause`, `step` and another
//   `hunt` do nothing. A hunt that waits (for a link's replay) and is not begun after all is
//   answered too: `hunt-done` ('cancelled'), with nothing tried.

/** How fast a run plays: 1/50, 1/20 or 1/5 of real time, real time, or as fast as it goes. */
export type Speed = 'fiftieth' | 'twentieth' | 'fifth' | 'real' | 'full';

export type ToWorker =
  /** `events`: the moment to begin at, after that many events; the run's start when it is left out. */
  | { readonly kind: 'start'; readonly description: RunDescription; readonly events?: number }
  /** The run known to fail with this bug (KNOWN_RUNS). */
  | { readonly kind: 'known'; readonly plantedBug: PlantedBug }
  /** The text after "#r=". */
  | { readonly kind: 'open'; readonly link: string }
  | { readonly kind: 'play'; readonly speed: Speed }
  | { readonly kind: 'pause' }
  | { readonly kind: 'step' }
  /** Go to the moment after this many events. */
  | { readonly kind: 'seek'; readonly events: number }
  /** `atEvents` null: now; a number: go there first. */
  | { readonly kind: 'inject'; readonly fault: Fault; readonly atEvents: number | null }
  | { readonly kind: 'cut-off-the-leader' }
  /**
   * Runs `seeds` seeds at most, from `from` (a seed's low half; the last must be a seed too), with
   * chaos on, until one fails; then shrinks it.
   */
  | {
      readonly kind: 'hunt';
      readonly plantedBug: PlantedBug | null;
      readonly from: number;
      readonly seeds: number;
    }
  /** Stops the hunt under way, or a new run on the way to its moment: a link's replay, or a start's. */
  | { readonly kind: 'cancel' }
  | { readonly kind: 'ping'; readonly id: number };

export type FromWorker =
  | {
      readonly kind: 'started';
      readonly description: RunDescription;
      readonly opened: 'fresh' | 'known' | 'link' | 'link-damaged' | 'hunt';
      /** Why a link could not be read ('link-damaged'), in words; null for every other run. */
      readonly reason: string | null;
    }
  /** A link's replay reached its moment: whether it gave the link's fingerprint there. */
  | { readonly kind: 'replayed'; readonly matches: boolean }
  | { readonly kind: 'trace-batch'; readonly first: number; readonly events: readonly TraceEvent[] }
  /** The run went back: forget trace events from this index on. */
  | { readonly kind: 'kept'; readonly events: number }
  | {
      readonly kind: 'state';
      readonly now: Micros;
      /** The run's events so far, and the trace events it holds: the page may hold more, after a seek. */
      readonly events: number;
      readonly traced: number;
      readonly playing: boolean;
      readonly speed: Speed;
      readonly ending: 'time' | 'events' | null;
      /** The run as it stands now, as the text after "#r=". */
      readonly link: string;
      /**
       * Of the servers not cut off, the leader of the highest term. A cut asked for at this moment
       * counts, though it comes a microsecond later.
       */
      readonly leader: NodeId | null;
      /**
       * The session paused itself: the run failed at this moment. It stays set while the run
       * rests there; any message that moves or changes the run clears it.
       */
      readonly pausedBy: 'failure' | null;
    }
  | { readonly kind: 'cluster'; readonly cluster: ClusterView }
  | { readonly kind: 'verdict'; readonly verdict: Verdict }
  | { readonly kind: 'refused'; readonly what: 'fault' | 'seek'; readonly reason: string }
  | {
      readonly kind: 'hunt-progress';
      readonly phase: 'hunting' | 'shrinking';
      /** Seeds run to their end. */
      readonly tried: number;
      /** The faults of the smallest failing run so far; null while hunting. */
      readonly faults: number | null;
    }
  | {
      readonly kind: 'hunt-done';
      readonly outcome: 'found' | 'nothing' | 'cancelled';
      /** Seeds run to their end, and those of them whose history the checker could not decide. */
      readonly tried: number;
      readonly undecided: number;
      /**
       * How many faults the smallest failing run has, and how it fails. Null when no seed failed;
       * for a hunt cancelled while shrinking, the smallest run found until then, which is not
       * loaded. The seed that failed is the last one tried: `from` + `tried` - 1.
       */
      readonly faults: number | null;
      readonly failure: Failure | null;
    }
  | { readonly kind: 'pong'; readonly id: number };
