import { describe, expect, it } from 'vitest';
import type { InvariantName } from '../../../src/engine/check/invariants.ts';
import type { PlantedBug } from '../../../src/engine/raft/bugs.ts';
import { n } from '../kernel/world.ts';
import { lead } from '../raft/cluster.ts';
import { checkedCluster, dropAll, pass } from './checked.ts';

interface Seen {
  readonly answered: boolean;
  readonly atFirstCrash: readonly InvariantName[];
  readonly atSecondCrash: readonly InvariantName[];
  readonly atEnd: readonly InvariantName[];
}

/**
 * n(0) leads term 1 and sends a write to n(1), n(2) and n(3); n(4) never gets it. The answers of
 * n(1) and n(2) make it committed, and n(0) answers the client. Then n(1) and n(2) crash before
 * any further save, and restart.
 */
function script(bug: PlantedBug | null): Seen {
  const cluster = checkedCluster(5, bug);
  lead(cluster, n(0));
  cluster.request(n(0), n(5), 1, { kind: 'write', key: 'x', value: 21 });
  for (const follower of [n(1), n(2), n(3)]) {
    pass(cluster, n(0), follower);
  }
  pass(cluster, n(1), n(0));
  pass(cluster, n(2), n(0));
  const answered = cluster.replies.some((reply) => reply.kind === 'answer' && reply.number === 1);
  dropAll(cluster);
  cluster.crash(n(1));
  const atFirstCrash = cluster.broken();
  cluster.crash(n(2));
  const atSecondCrash = cluster.broken();
  cluster.restart(n(1));
  cluster.restart(n(2));
  return { answered, atFirstCrash, atSecondCrash, atEnd: cluster.broken() };
}

describe('the planted bug "answer-before-saving" (Figure 2)', () => {
  it('without it, an acknowledged write survives the crash of the followers that took it', () => {
    expect(script(null)).toEqual({
      answered: true,
      atFirstCrash: [],
      atSecondCrash: [],
      atEnd: [],
    });
  });

  it('with it, the write is lost from their disks and stays on too few', () => {
    expect(script('answer-before-saving')).toEqual({
      answered: true,
      atFirstCrash: [],
      atSecondCrash: ['acknowledged-write-kept'],
      atEnd: ['acknowledged-write-kept'],
    });
  });
});
