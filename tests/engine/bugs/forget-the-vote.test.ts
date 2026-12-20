import { describe, expect, it } from 'vitest';
import type { InvariantName } from '../../../src/engine/check/invariants.ts';
import type { PlantedBug } from '../../../src/engine/raft/bugs.ts';
import { n } from '../kernel/world.ts';
import { lead } from '../raft/cluster.ts';
import { checkedCluster, dropAll, standAndAsk } from './checked.ts';

interface Seen {
  readonly leaders: readonly number[];
  readonly broken: readonly InvariantName[];
}

/**
 * After term 1, n(1) wins term 2 with the votes of n(2) and n(3). n(3) crashes and restarts, and
 * n(4) stands for term 2 too, asking n(3) and n(0).
 */
function script(bug: PlantedBug | null): Seen {
  const cluster = checkedCluster(5, bug);
  lead(cluster, n(0));
  standAndAsk(cluster, n(1), [n(2), n(3)]);
  expect([cluster.server(n(1)).role, cluster.server(n(1)).term]).toEqual(['leader', 2]);
  cluster.crash(n(3));
  cluster.restart(n(3));
  dropAll(cluster);
  standAndAsk(cluster, n(4), [n(3), n(0)]);
  expect(cluster.server(n(4)).term).toBe(2);
  const leaders = [0, 1, 2, 3, 4].filter((id) => cluster.server(n(id)).role === 'leader');
  return { leaders, broken: cluster.broken() };
}

describe('the planted bug "forget-the-vote" (5.2, Figure 2)', () => {
  it('without it, a server that restarts remembers its vote and refuses a second one', () => {
    expect(script(null)).toEqual({ leaders: [1], broken: [] });
  });

  it('with it, the server votes twice in term 2 and two servers lead it', () => {
    expect(script('forget-the-vote')).toEqual({
      leaders: [1, 4],
      broken: ['one-leader-per-term'],
    });
  });
});
