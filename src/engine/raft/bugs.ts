// The deliberate mistakes a run can be told to make, one at a time. Each place it changes the code
// is guarded by a comparison with its name; with none named, the code is the correct one. Seven of
// the eight change one place. The lease of "trust-the-clock" needs its bookkeeping in seven, all in
// step.ts: a server that boots waits out a promise it may have forgotten, a promise refuses other
// candidates, a new leader starts without echoed stamps, a leader stamps each append-entries, a
// follower that accepts one promises its vote, the leader renews its lease from the echoes, and it
// answers reads while the lease runs.
// Sections are those of the Raft paper (Ongaro and Ousterhout, extended version).

/** Each one's mistake is said in one sentence in PLANTED_BUG_MISTAKES. */
export type PlantedBug =
  | 'vote-for-anyone'
  | 'count-old-terms'
  | 'forget-the-vote'
  | 'answer-before-saving'
  | 'read-from-memory'
  | 'trust-the-clock'
  | 'apply-twice'
  | 'keep-the-wrong-tail';

/**
 * What each planted bug gets wrong, in one sentence, with the section of the paper it breaks. The
 * one place these words are written: the Lab says them when a bug is chosen, and the case pages
 * name the same mistakes.
 */
export const PLANTED_BUG_MISTAKES: Readonly<Record<PlantedBug, string>> = {
  'vote-for-anyone': 'A vote is granted without comparing logs (5.4.1).',
  'count-old-terms':
    'A leader commits an entry of an earlier term by counting its copies (5.4.2, Figure 8).',
  'forget-the-vote': 'A granted vote is not saved, so it does not survive a crash (5.2, Figure 2).',
  'answer-before-saving':
    'A follower answers for new entries before they are safe on its disk (Figure 2).',
  'read-from-memory':
    'A leader answers a read from its own memory without confirming that it still leads (section 8).',
  'trust-the-clock':
    'A leader answers reads under a time lease, which fails when the clocks drift too far apart (section 8).',
  'apply-twice': 'A retried request is not recognised, so it can be applied twice (section 8).',
  'keep-the-wrong-tail':
    'A follower keeps its own entry where the leader’s log has another of a different term (5.3).',
};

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
