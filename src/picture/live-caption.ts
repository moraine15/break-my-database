import type { Micros, NodeId } from '../engine/kernel/units.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import { called, cutOffWords, electedWords } from './model.ts';

// What the home page says beside its live run, in the still caption's own words (model.ts): who
// leads, who was cut off and who won the next term. It files the trace as it comes, so what it says
// is true of the newest event it holds, and saying it costs nothing.
//
// It knows of one kind of fault, a server cut off from the others, which is all the home page does:
// nothing on that page crashes a server or heals a link.

/** Cut off from the other servers. */
export interface Cut {
  readonly node: NodeId;
  readonly at: Micros;
}

export interface LiveCaption {
  /** Trace events in order, as they arrive. */
  add(events: readonly TraceEvent[]): void;
  /** Every server cut off so far, in order, each once. */
  cuts(): readonly Cut[];
  /**
   * Who leads now: of the servers not cut off, the leader of the highest term. A leader that was
   * cut off goes on believing it leads its own, older term, and does not count.
   */
  leader(): NodeId | null;
  /** The caption at the newest event. */
  said(): string;
}

/**
 * With this many of the five servers cut off, the two left are no majority: neither can win a term,
 * and no server can commit another entry. Clients still reach every server, and an answer already on
 * its way when the last leader was cut off still arrives (up to 10 ms of the run later); so the
 * caption says what can no longer be carried out, which is so from the moment of the cut, and not
 * that nothing more is answered.
 */
export const NO_MAJORITY = 3;
const NO_MAJORITY_WORDS =
  'Three of the five servers are cut off now: the two left cannot elect a leader, so no more operations can be carried out.';

interface Asked {
  readonly at: Micros;
  answeredAt: Micros | null;
}

export function createLiveCaption(): LiveCaption {
  /** The term each server leads, for those that lead one. */
  const leads = new Map<NodeId, number>();
  let led = false;
  const cuts: Cut[] = [];
  // The last cut: the term its server led, who first led a later one, and the operations open at
  // the cut or asked after it, until someone did.
  let term = 0;
  let won: { readonly node: NodeId; readonly at: Micros; readonly term: number } | null = null;
  let asked: Asked[] = [];
  /** Each client's open operation: a client has one at a time. */
  const open = new Map<NodeId, Asked>();

  const isCut = (node: NodeId): boolean => cuts.some((cut) => cut.node === node);

  function leader(): NodeId | null {
    let found: NodeId | null = null;
    let highest = -1;
    for (const [node, inTerm] of leads) {
      if (inTerm > highest && !isCut(node)) {
        found = node;
        highest = inTerm;
      }
    }
    return found;
  }

  function file(event: TraceEvent): void {
    switch (event.kind) {
      case 'role':
        if (event.role !== 'leader') {
          leads.delete(event.node);
          break;
        }
        leads.set(event.node, event.term);
        led = true;
        if (cuts.length > 0 && won === null && event.term > term) {
          won = { node: event.node, at: event.at, term: event.term };
        }
        break;
      case 'fault':
        if (event.fault.kind === 'isolate' && !isCut(event.fault.node)) {
          const { node } = event.fault;
          cuts.push({ node, at: event.at });
          term = leads.get(node) ?? term;
          won = null;
          asked = [...open.values()];
        }
        break;
      case 'invoked': {
        const operation: Asked = { at: event.at, answeredAt: null };
        open.set(event.client, operation);
        if (cuts.length > 0 && won === null) {
          asked.push(operation);
        }
        break;
      }
      case 'completed': {
        const operation = open.get(event.client);
        if (operation !== undefined) {
          operation.answeredAt = event.at;
          open.delete(event.client);
        }
        break;
      }
      default:
    }
  }

  return {
    add(events) {
      for (const event of events) {
        file(event);
      }
    },
    cuts: () => cuts,
    leader,
    said() {
      const last = cuts.at(-1);
      if (last === undefined) {
        const node = leader();
        if (node === null) {
          return led ? 'No server leads right now.' : 'No server leads yet.';
        }
        return `${called(node)} leads term ${String(leads.get(node))}.`;
      }
      const cut = cutOffWords(last.node, last.at);
      if (cuts.length >= NO_MAJORITY) {
        return `${cut} ${NO_MAJORITY_WORDS}`;
      }
      if (won === null) {
        return cut;
      }
      const { at } = won;
      const waited = asked.filter(
        (operation) =>
          operation.at < at && (operation.answeredAt === null || operation.answeredAt > at),
      ).length;
      return `${cut} ${electedWords(last.at, won, waited)}`;
    },
  };
}
