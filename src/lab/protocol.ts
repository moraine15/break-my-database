import type { Fault } from '../engine/kernel/faults.ts';
import type { Micros, NodeId } from '../engine/kernel/units.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import type { ClusterView, PlantedBug, RunDescription, Verdict } from '../engine/run.ts';

// The messages between the Lab's page and the worker that runs the database. Plain data only:
// everything here can be posted from one to the other.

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
      readonly opened: 'fresh' | 'known' | 'link' | 'link-differs' | 'link-damaged';
      /** Why a link was not used, in words. */
      readonly reason: string | null;
    }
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
      /** The session paused itself: the run has just failed. */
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
