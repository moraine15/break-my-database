import { describe, expect, it } from 'vitest';
import type { InvariantName } from '../../../src/engine/check/invariants.ts';
import type { PlantedBug } from '../../../src/engine/raft/bugs.ts';
import { n } from '../kernel/world.ts';
import { lead } from '../raft/cluster.ts';
import { checkedCluster, pass, settleAmong } from './checked.ts';

interface Seen {
  readonly elected: boolean;
  readonly atElection: readonly InvariantName[];
  readonly atEnd: readonly InvariantName[];
}

/**
 * n(0) leads term 1 and commits a write on n(0), n(1) and n(2); n(3) and n(4) never get it. n(3),
 * whose log is shorter, stands for term 2 and asks n(1) and n(2) first; then everything left is
 * delivered.
 */
function script(bug: PlantedBug | null): Seen {
  const cluster = checkedCluster(5, bug);
  lead(cluster, n(0));
  cluster.request(n(0), n(5), 1, { kind: 'write', key: 'x', value: 21 });
  settleAmong(cluster, [n(0), n(1), n(2)]);
  expect(cluster.server(n(0)).commitIndex).toBe(2);

  cluster.timeout(n(3), 'election');
  for (const voter of [n(1), n(2), n(4), n(0)]) {
    pass(cluster, n(3), voter);
    pass(cluster, voter, n(3));
  }
  const candidate = cluster.server(n(3));
  const elected = candidate.role === 'leader' && candidate.term === 2;
  const atElection = cluster.broken();
  cluster.settle();
  return { elected, atElection, atEnd: cluster.broken() };
}

describe('the planted bug "vote-for-anyone" (5.4.1)', () => {
  it('without it, a server that lacks a committed entry is not elected', () => {
    expect(script(null)).toEqual({ elected: false, atElection: [], atEnd: [] });
  });

  it('with it, that server leads without the entry, then has it overwritten', () => {
    // The entry is the client's acknowledged write: as the new leader's entry replaces it on the
    // servers that held it, it drops below a majority before the new leader commits its own.
    expect(script('vote-for-anyone')).toEqual({
      elected: true,
      atElection: ['leader-completeness'],
      atEnd: ['leader-completeness', 'acknowledged-write-kept', 'state-machine-safety'],
    });
  });
});
