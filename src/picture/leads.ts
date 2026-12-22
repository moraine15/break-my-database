import type { Fault } from '../engine/kernel/faults.ts';
import { nodeId } from '../engine/kernel/units.ts';
import type { NodeId } from '../engine/kernel/units.ts';

// Who leads, by the one rule the Lab and the home page share: of the servers not cut off, the
// leader of the highest term. A leader that was cut off goes on believing it leads its own, older
// term, and does not count.

/** Which servers are cut off, worked out from the faults that came. */
export interface CutOff {
  /** A fault that was applied, in the order they came. */
  add(fault: Fault): void;
  /** Whether every link from this server to another server is cut. */
  has(node: NodeId): boolean;
}

export function createCutOff(servers: number): CutOff {
  // By server: the other servers its link to is cut.
  let cuts = Array.from({ length: servers }, () => new Set<NodeId>());
  const cut = (a: NodeId, b: NodeId): void => {
    if (a === b) return;
    cuts[a]?.add(b);
    cuts[b]?.add(a);
  };
  const all = Array.from({ length: servers }, (_, node) => nodeId(node));
  return {
    add(fault) {
      switch (fault.kind) {
        case 'cut-link':
          cut(fault.a, fault.b);
          break;
        case 'isolate':
          for (const other of all) cut(fault.node, other);
          break;
        case 'partition':
          for (const inside of fault.side) {
            for (const other of all) {
              if (!fault.side.includes(other)) cut(inside, other);
            }
          }
          break;
        case 'heal-all':
          cuts = cuts.map(() => new Set());
          break;
        default:
        // No other fault cuts a link or mends one.
      }
    },
    has: (node) => cuts[node]?.size === servers - 1,
  };
}

/** A server that believes it leads, and the term it leads. */
export interface Leading {
  readonly node: NodeId;
  readonly term: number;
}

/** Of these, the one that leads the highest term; null when there is none. */
export function highest(leading: Iterable<Leading>): NodeId | null {
  let found: Leading | null = null;
  for (const one of leading) {
    if (found === null || one.term > found.term) found = one;
  }
  return found === null ? null : found.node;
}

/** Who leads: of the servers not cut off, the leader of the highest term; null when there is none. */
export function whoLeads(leading: readonly Leading[], cutOff: Pick<CutOff, 'has'>): NodeId | null {
  return highest(leading.filter(({ node }) => !cutOff.has(node)));
}
