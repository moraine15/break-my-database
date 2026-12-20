// The deliberate mistakes a run can be told to make, one at a time. Each place it changes the code
// is guarded by a comparison with its name; with none named, the code is the correct one. Seven of
// the eight change one place. The lease of "trust-the-clock" needs its bookkeeping in seven, all in
// step.ts: a server that boots waits out a promise it may have forgotten, a promise refuses other
// candidates, a new leader starts without echoed stamps, a leader stamps each append-entries, a
// follower that accepts one promises its vote, the leader renews its lease from the echoes, and it
// answers reads while the lease runs.
// Sections are those of the Raft paper (Ongaro and Ousterhout, extended version).

export type PlantedBug =
  /** A vote is granted without comparing logs (5.4.1). */
  | 'vote-for-anyone'
  /** A leader commits an entry of an earlier term by counting its copies (5.4.2, Figure 8). */
  | 'count-old-terms'
  /** A granted vote is not saved, so it does not survive a crash (5.2, Figure 2). */
  | 'forget-the-vote'
  /** A follower answers for new entries before they are safe on its disk (Figure 2). */
  | 'answer-before-saving'
  /** A leader answers a read from its own memory without confirming that it still leads (section 8). */
  | 'read-from-memory'
  /** A leader answers reads under a time lease, correct only while clocks agree (section 8). */
  | 'trust-the-clock'
  /** A retried request is not recognised, so it can be applied twice (section 8). */
  | 'apply-twice'
  /** A follower keeps its own entry where the leader's log has another of a different term (5.3). */
  | 'keep-the-wrong-tail';

export const PLANTED_BUGS: readonly PlantedBug[] = [
  'vote-for-anyone',
  'count-old-terms',
  'forget-the-vote',
  'answer-before-saving',
  'read-from-memory',
  'trust-the-clock',
  'apply-twice',
  'keep-the-wrong-tail',
];
