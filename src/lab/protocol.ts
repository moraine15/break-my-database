import type { Fault } from '../engine/kernel/faults.ts';
import type { Micros, NodeId } from '../engine/kernel/units.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import type { ClusterView, PlantedBug, RunDescription, Verdict } from '../engine/run.ts';

// The messages between the Lab's page and the worker that runs the database. Plain data only:
// everything here can be posted from one to the other.
//
// The page keeps every trace event it is sent, by index, and draws from them:
// - `started`: forget the trace you hold, a new run begins. Its description is the one this
//   engine runs: a description is always run by this engine, so it carries this engine's version
//   whatever was asked (`reason` says so when the version asked was another).
// - `trace-batch`: the trace entries from index `first` on. A batch whose `first` is below what the
//   page holds repeats entries it has (the run went back and is playing on through the same
//   events): the page keeps what it has and adds only what is past its end. A batch never starts
//   past the page's end, and never holds more than one slice's worth of the run.
// - `kept`: the run's past changed: forget the trace entries from this index on.
//
// The order of what comes, for the two things that take more than one call:
// - Opening a link: `started` (opened 'link'), with the run's first entries as a batch; then, for
//   each slice of the replay, a `trace-batch`, a `state` (not playing) and a `cluster`; then
//   `replayed`; then `state` and `cluster` at the link's moment; then `verdict`. A `cancel` stops
//   the replay where it is: `state` and `cluster` there, then `verdict`, and no `replayed`.
// - A failure's pause: the slice that ends at the failure, or that notices it, posts its
//   `trace-batch`, `state` (still playing) and `cluster`; the calls after it may post nothing while
//   the session goes back to the failure's own moment; then come `state` (playing: false,
//   pausedBy: 'failure'), `cluster` and `verdict`, all three at that moment, in one call.

/** How fast a run plays: 1/50, 1/20 or 1/5 of real time, real time, or as fast as it goes. */
export type Speed = 'fiftieth' | 'twentieth' | 'fifth' | 'real' | 'full';

export type ToWorker =
  | { readonly kind: 'start'; readonly description: RunDescription }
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
  | { readonly kind: 'hunt'; readonly plantedBug: PlantedBug | null; readonly seeds: number }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'ping'; readonly id: number };

export type FromWorker =
  | {
      readonly kind: 'started';
      readonly description: RunDescription;
      readonly opened: 'fresh' | 'known' | 'link' | 'link-damaged';
      /** Why a link or a description was not used as asked, in words. */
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
      readonly tried: number;
      readonly runs: number;
    }
  | {
      readonly kind: 'hunt-done';
      readonly found: boolean;
      readonly tried: number;
      readonly faults: number;
      readonly sentence: string | null;
    }
  | { readonly kind: 'pong'; readonly id: number };
