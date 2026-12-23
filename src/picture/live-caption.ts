import type { Micros, NodeId } from '../engine/kernel/units.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import { SERVERS } from '../engine/run.ts';
import { createCutOff, whoLeads } from './leads.ts';
import { cutOffWords, electedWords } from './model.ts';
import { called } from './words.ts';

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
  /** Who leads now, by the rule of leads.ts. */
  leader(): NodeId | null;
  /**
   * When what the last cut led to was settled: the election of the next leader, or the cut itself
   * if it left no majority to elect one. Null before the first cut, and until then.
   */
  settledAt(): Micros | null;
  /**
   * The caption at the newest event. `stopped`: the run has stopped by itself, and with no majority
   * left the caption leaves out what can no longer happen in it.
   */
  said(stopped?: boolean): string;
  /** Of that, what the last cut led to, without the cut's own sentence: "" until it is settled. */
  came(stopped?: boolean): string;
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
  'Three of the five servers are cut off now: the two left cannot elect a leader';
const NOTHING_MORE = ', so no more operations can be carried out';

interface Asked {
  readonly at: Micros;
  answeredAt: Micros | null;
}

export function createLiveCaption(): LiveCaption {
  /** The term each server leads, for those that lead one. */
  const leads = new Map<NodeId, number>();
  let led = false;
  const cuts: Cut[] = [];
  const cutOff = createCutOff(SERVERS);
  // The last cut: the term its server led, who first led a later one, and the operations open at
  // the cut or asked after it, until someone did.
  let term = 0;
  let won: { readonly node: NodeId; readonly at: Micros; readonly term: number } | null = null;
  let asked: Asked[] = [];
  /** Each client's open operation: a client has one at a time. */
  const open = new Map<NodeId, Asked>();

  const isCut = (node: NodeId): boolean => cuts.some((cut) => cut.node === node);

  const leader = (): NodeId | null =>
    whoLeads(
      [...leads].map(([node, inTerm]) => ({ node, term: inTerm })),
      cutOff,
    );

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
        if (event.applied) cutOff.add(event.fault);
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

  function came(stopped = false): string {
    const last = cuts.at(-1);
    if (last !== undefined && cuts.length >= NO_MAJORITY) {
      return `${NO_MAJORITY_WORDS}${stopped ? '' : NOTHING_MORE}.`;
    }
    if (last === undefined || won === null) {
      return '';
    }
    const { at } = won;
    const waited = asked.filter(
      (operation) =>
        operation.at < at && (operation.answeredAt === null || operation.answeredAt > at),
    ).length;
    return electedWords(last.at, won, waited);
  }

  return {
    came,
    add(events) {
      for (const event of events) {
        file(event);
      }
    },
    cuts: () => cuts,
    leader,
    settledAt: () => (cuts.length >= NO_MAJORITY ? cuts.at(-1)?.at : won?.at) ?? null,
    said(stopped = false) {
      const last = cuts.at(-1);
      if (last === undefined) {
        const node = leader();
        if (node === null) {
          return led ? 'No server leads right now.' : 'No server leads yet.';
        }
        return `${called(node)} leads term ${String(leads.get(node))}.`;
      }
      return `${cutOffWords(last.node, last.at)} ${came(stopped)}`.trimEnd();
    },
  };
}
