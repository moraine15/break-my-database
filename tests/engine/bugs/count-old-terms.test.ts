import { describe, expect, it } from 'vitest';
import type { InvariantName } from '../../../src/engine/check/invariants.ts';
import type { PlantedBug } from '../../../src/engine/raft/bugs.ts';
import { MAX_BATCH } from '../../../src/engine/raft/step.ts';
import { n } from '../kernel/world.ts';
import { lead } from '../raft/cluster.ts';
import { checkedCluster, dropAll, pass, settleAmong, standAndAsk } from './checked.ts';

interface Seen {
  /** n(0)'s commit index once a majority holds its old entries and not its new one. */
  readonly counted: number;
  readonly atCounting: readonly InvariantName[];
  readonly atElection: readonly InvariantName[];
  readonly atEnd: readonly InvariantName[];
}

/**
 * Figure 8 of the paper, steps (a) to (d), one term later than the figure's, since here every
 * leader starts its term with an entry of its own (section 8) and the first term is spent on one.
 * That same entry is why n(0) holds MAX_BATCH old entries: only then does one message carry the
 * old entries to a majority without the new leader's own entry after them.
 */
function script(bug: PlantedBug | null): Seen {
  const cluster = checkedCluster(5, bug);
  lead(cluster, n(0));
  // (a) n(0) leads term 1 and puts its writes on n(1) alone.
  for (let number = 1; number <= MAX_BATCH; number += 1) {
    cluster.request(n(0), n(5), number, { kind: 'write', key: 'x', value: number });
    settleAmong(cluster, [n(0), n(1)]);
  }
  // (b) n(0) crashes; n(4) wins term 2 with the votes of n(2) and n(3), takes an entry of its own
  // at position 2, and crashes before anyone gets it.
  cluster.crash(n(0));
  standAndAsk(cluster, n(4), [n(2), n(3)]);
  expect([cluster.server(n(4)).role, cluster.server(n(4)).term]).toEqual(['leader', 2]);
  cluster.crash(n(4));
  dropAll(cluster);
  // (c) n(0) restarts, wins term 3, and puts its term 1 writes on n(2): with n(1) they are on a
  // majority. Its own entry of term 3 is on n(1) only.
  cluster.restart(n(0));
  cluster.timeout(n(0), 'election');
  dropAll(cluster);
  standAndAsk(cluster, n(0), [n(1), n(2), n(3)]);
  expect([cluster.server(n(0)).role, cluster.server(n(0)).term]).toEqual(['leader', 3]);
  pass(cluster, n(0), n(1));
  pass(cluster, n(1), n(0));
  pass(cluster, n(0), n(2)); // refused: n(2) lacks the entries before the new one
  pass(cluster, n(2), n(0));
  pass(cluster, n(0), n(2)); // the term 1 writes, one message's worth
  pass(cluster, n(2), n(0));
  const counted = cluster.server(n(0)).commitIndex;
  const atCounting = cluster.broken();
  dropAll(cluster);
  // (d) n(0) crashes; n(4) restarts and wins term 4 with the votes of n(2) and n(3), its last
  // entry being of term 2; then everything is delivered and its log replaces theirs.
  cluster.crash(n(0));
  cluster.restart(n(4));
  cluster.timeout(n(4), 'election');
  dropAll(cluster);
  standAndAsk(cluster, n(4), [n(2), n(3)]);
  expect([cluster.server(n(4)).role, cluster.server(n(4)).term]).toEqual(['leader', 4]);
  const atElection = cluster.broken();
  cluster.settle();
  expect(cluster.server(n(4)).commitIndex).toBe(3);
  return { counted, atCounting, atElection, atEnd: cluster.broken() };
}

describe('the planted bug "count-old-terms" (5.4.2, Figure 8)', () => {
  it('without it, entries of an old term on a majority are not committed', () => {
    expect(script(null)).toEqual({ counted: 0, atCounting: [], atElection: [], atEnd: [] });
  });

  it('with it, they are committed and then replaced by a later leader', () => {
    // Leader completeness speaks first, when n(4) is elected without them; state machine safety
    // follows when n(4) commits its own entry at their place.
    expect(script('count-old-terms')).toEqual({
      counted: MAX_BATCH + 1,
      atCounting: [],
      atElection: ['leader-completeness'],
      atEnd: ['leader-completeness', 'state-machine-safety'],
    });
  });
});
