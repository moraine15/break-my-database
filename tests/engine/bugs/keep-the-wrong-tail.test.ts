import { describe, expect, it } from 'vitest';
import type { InvariantName } from '../../../src/engine/check/invariants.ts';
import { entryAt } from '../../../src/engine/raft/log.ts';
import type { PlantedBug } from '../../../src/engine/raft/bugs.ts';
import { index } from '../../../src/engine/raft/types.ts';
import { n } from '../kernel/world.ts';
import { lead } from '../raft/cluster.ts';
import { checkedCluster, dropAll, pass, standAndAsk } from './checked.ts';

interface Seen {
  /** The terms of n(1)'s entries, in order. */
  readonly terms: readonly number[];
  readonly broken: readonly InvariantName[];
}

/**
 * n(0) leads term 1 and puts a write at position 2 on n(1) alone, so it is never committed. n(2)
 * wins term 2 with the votes of n(3) and n(4), with an entry of its own at position 2, takes a
 * write at position 3, and sends both to n(1) in one message.
 */
function script(bug: PlantedBug | null): Seen {
  const cluster = checkedCluster(5, bug);
  lead(cluster, n(0));
  cluster.request(n(0), n(5), 1, { kind: 'write', key: 'x', value: 21 });
  pass(cluster, n(0), n(1));
  pass(cluster, n(1), n(0));
  dropAll(cluster);
  standAndAsk(cluster, n(2), [n(3), n(4)]);
  expect([cluster.server(n(2)).role, cluster.server(n(2)).term]).toEqual(['leader', 2]);
  dropAll(cluster);
  cluster.request(n(2), n(6), 1, { kind: 'write', key: 'y', value: 37 });
  pass(cluster, n(2), n(1));
  const { log } = cluster.server(n(1));
  const terms = Array.from({ length: log.length }, (_, at) => entryAt(log, index(at + 1)).term);
  return { terms, broken: cluster.broken() };
}

describe('the planted bug "keep-the-wrong-tail" (5.3)', () => {
  it("without it, the follower replaces its entry with the leader's", () => {
    expect(script(null)).toEqual({ terms: [1, 2, 2], broken: [] });
  });

  it("with it, the follower keeps its own entry below the leader's next one", () => {
    expect(script('keep-the-wrong-tail')).toEqual({ terms: [1, 1, 2], broken: ['log-matching'] });
  });
});
