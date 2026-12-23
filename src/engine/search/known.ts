import type { Shape } from '../check/explain.ts';
import type { InvariantName } from '../check/invariants.ts';
import type { Intervention } from '../kernel/faults.ts';
import { micros, nodeId } from '../kernel/units.ts';
import { CALM, ENGINE_VERSION } from '../run.ts';
import type { Chaos, PlantedBug, RunDescription } from '../run.ts';

// One run for each planted bug that shows it, as a description that replays from itself alone:
// what a case page or the Lab links to. tests/engine/bugs/matrix.test.ts holds that each still
// fails as written here, and that each runs clean without its bug.
//
// Five were found by the hunt (`node tools/hunt.ts --bug <name> --seeds 5000`, seeds from 1, chaos
// on) and then shrunk with its default budget of 300 runs: the description is the shrunk one, the
// schedule off and the faults still needed listed. read-from-memory and apply-twice were hunted
// and shrunk again once a smaller run had to keep the shape of the checker's explanation.
//
// For four of the five the same command gives the run below today. For read-from-memory it does
// not: that run was shrunk while the checker still called more reads a lost write than it does now
// (explain.ts), and which smaller runs keep the shape decides the way the shrinking goes. Today the
// same seed 1 shrinks to four faults (a crash, a cut link, a restart and a split) and fails by
// 85.947761 s. The run below has one fault and still fails with the same shape, so it stays.
//
// The hunt found none for the other three in 5,000 seeds, because each needs things to fall
// together that the random schedule almost never brings (src/content/cases.ts says which): those
// are directed runs, a seed and a few faults at exact times, placed by a script that steps the run and looks at it (tests/engine/bugs/directed.ts).
// Engine version 1.

/** How a known run fails: the rule it breaks, or the shape of the checker's explanation. */
export type KnownFailure =
  | { readonly kind: 'rule'; readonly invariant: InvariantName }
  | { readonly kind: 'not-linearizable'; readonly shape: Shape };

/** How it was found: by the hunt, after this many seeds from 1, or by a run aimed at the bug. */
export type FoundBy =
  { readonly by: 'hunt'; readonly seedsTried: number } | { readonly by: 'directed' };

export interface KnownRun {
  readonly description: RunDescription;
  readonly fails: KnownFailure;
  readonly found: FoundBy;
}

const MESSAGES_ONLY: Chaos = { messages: true, schedule: false };

function described(
  plantedBug: PlantedBug,
  chaos: Chaos,
  low: number,
  interventions: readonly Intervention[],
): RunDescription {
  return {
    engineVersion: ENGINE_VERSION,
    plantedBug,
    chaos,
    seed: { high: 0, low },
    interventions,
  };
}

const n1 = nodeId(0);
const n2 = nodeId(1);
const n3 = nodeId(2);
const n4 = nodeId(3);
const n5 = nodeId(4);

export const KNOWN_RUNS: Readonly<Record<PlantedBug, KnownRun>> = {
  // Seed 1. n1 is cut off from the others and comes back; with a vote granted without comparing
  // logs, it is elected without an entry the others had committed.
  'vote-for-anyone': {
    description: described('vote-for-anyone', CALM, 1, [
      { at: micros(4_967_099), fault: { kind: 'partition', side: [n1] } },
      { at: micros(7_220_919), fault: { kind: 'heal-all' } },
    ]),
    fails: { kind: 'rule', invariant: 'leader-completeness' },
    found: { by: 'hunt', seedsTried: 1 },
  },

  // Directed. Seed 1, no chaos (the steps are in tests/engine/bugs/directed.ts). n2 leads, is cut
  // off with n1 and n3 down, and takes requests it cannot commit until it holds 66 entries more
  // than the others. n1 and n3 come back and n5 is elected; it is cut off and crashed 1 µs later,
  // with its own first entry on its disk alone, and n4 is crashed. After the heal n2 is elected
  // again and sends n1 and n3 64 entries of its old term without one of its own; counting their
  // copies, it commits them. It is cut off 1 µs later and n5 restarts; n5's last entry has a later
  // term than anything n1 and n3 hold, so they elect it, and it lacks the 64.
  'count-old-terms': {
    description: described('count-old-terms', CALM, 1, [
      { at: micros(2_001_653), fault: { kind: 'isolate', node: n2 } },
      { at: micros(2_001_653), fault: { kind: 'crash', node: n1 } },
      { at: micros(2_001_653), fault: { kind: 'crash', node: n3 } },
      { at: micros(12_634_484), fault: { kind: 'restart', node: n1 } },
      { at: micros(12_634_484), fault: { kind: 'restart', node: n3 } },
      { at: micros(12_663_920), fault: { kind: 'isolate', node: n5 } },
      { at: micros(12_663_920), fault: { kind: 'crash', node: n5 } },
      { at: micros(12_663_920), fault: { kind: 'crash', node: n4 } },
      { at: micros(12_783_419), fault: { kind: 'heal-all' } },
      { at: micros(13_078_541), fault: { kind: 'isolate', node: n2 } },
      { at: micros(13_078_541), fault: { kind: 'restart', node: n5 } },
    ]),
    fails: { kind: 'rule', invariant: 'leader-completeness' },
    found: { by: 'directed' },
  },

  // Directed. Seed 14, no chaos. In the first election n2 and n3 both stand in term 1; n4 grants
  // n2 its vote while n3's request is on its way. n4 crashes 1 µs after granting and restarts 1 µs
  // before n3's request arrives; having saved the term and not the vote, it grants n3 its vote
  // too, and both lead term 1.
  'forget-the-vote': {
    description: described('forget-the-vote', CALM, 14, [
      { at: micros(159_012), fault: { kind: 'crash', node: n4 } },
      { at: micros(160_456), fault: { kind: 'restart', node: n4 } },
    ]),
    fails: { kind: 'rule', invariant: 'one-leader-per-term' },
    found: { by: 'directed' },
  },

  // Seed 2. Three crashes leave an acknowledged write on two servers: the followers had answered for
  // it before it was safe on theirs.
  'answer-before-saving': {
    description: described('answer-before-saving', CALM, 2, [
      { at: micros(8_087_707), fault: { kind: 'crash', node: n1 } },
      { at: micros(11_175_535), fault: { kind: 'crash', node: n5 } },
      { at: micros(13_176_778), fault: { kind: 'crash', node: n3 } },
    ]),
    fails: { kind: 'rule', invariant: 'acknowledged-write-kept' },
    found: { by: 'hunt', seedsTried: 2 },
  },

  // Seed 1, message chaos on. At 75.1 s the partition cuts off n2, the leader, with n1; n5 is
  // elected, but n2 keeps answering reads from its own store: at 80.93 s c1 reads x = 12374 from
  // it, after c3's write of x = 14199 was acknowledged at 80.83 s.
  'read-from-memory': {
    description: described('read-from-memory', MESSAGES_ONLY, 1, [
      { at: micros(75_133_508), fault: { kind: 'partition', side: [n1, n2] } },
    ]),
    fails: { kind: 'not-linearizable', shape: 'stale-read' },
    found: { by: 'hunt', seedsTried: 1 },
  },

  // Directed, from its own test (tests/engine/bugs/trust-the-clock.test.ts). Seed 67, no chaos.
  // n3 leads at 2 s; 1 µs later its clock slows to a quarter of true speed and it is cut off. Its
  // lease of 100 ms lasts 400 ms of true time, while the others' promises last 150 ms, so it
  // answers reads after a new leader has taken writes.
  'trust-the-clock': {
    description: described('trust-the-clock', CALM, 67, [
      { at: micros(2_000_001), fault: { kind: 'clock-rate', node: n3, partsPerMillion: 250_000 } },
      { at: micros(2_000_001), fault: { kind: 'isolate', node: n3 } },
    ]),
    fails: { kind: 'not-linearizable', shape: 'stale-read' },
    found: { by: 'directed' },
  },

  // Seed 1, message chaos on, and n5 paused for 1.9 s at 11.2 s. At 66.15 s c3's change of x
  // from 10711 to 10727 takes effect, but the network loses its answer. c3 asks again, and the
  // leader applies the retry a second time instead of giving the answer it remembered: x is
  // 10727 by then, so the change fails, and c3 is told it did not happen, though c4 read 10727.
  'apply-twice': {
    description: described('apply-twice', MESSAGES_ONLY, 1, [
      { at: micros(11_236_889), fault: { kind: 'pause', node: n5, forMicros: micros(1_882_439) } },
    ]),
    fails: { kind: 'not-linearizable', shape: 'failed-change-happened' },
    found: { by: 'hunt', seedsTried: 1 },
  },

  // Seed 1, message chaos on. n3 is cut off and comes back, and n5 is paused: a follower keeps an
  // entry of its own where the leader's log has another, and applies it.
  'keep-the-wrong-tail': {
    description: described('keep-the-wrong-tail', MESSAGES_ONLY, 1, [
      { at: micros(3_425_716), fault: { kind: 'isolate', node: n3 } },
      { at: micros(7_220_919), fault: { kind: 'heal-all' } },
      { at: micros(11_236_889), fault: { kind: 'pause', node: n5, forMicros: micros(1_882_439) } },
    ]),
    fails: { kind: 'rule', invariant: 'state-machine-safety' },
    found: { by: 'hunt', seedsTried: 1 },
  },
};
