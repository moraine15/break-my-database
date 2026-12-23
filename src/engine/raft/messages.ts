import { unreachable } from '../assert.ts';
import type { Micros, NodeId } from '../kernel/units.ts';
import { KEYS } from '../kv/store.ts';
import type { Op, Result } from '../kv/store.ts';
import type { Entry, Index, Term } from './types.ts';

export type PeerMessage =
  | {
      readonly kind: 'request-vote';
      readonly term: Term;
      readonly lastLogIndex: Index;
      readonly lastLogTerm: Term;
    }
  | { readonly kind: 'vote'; readonly term: Term; readonly granted: boolean }
  | {
      readonly kind: 'append-entries';
      readonly term: Term;
      readonly prevLogIndex: Index;
      readonly prevLogTerm: Term;
      readonly entries: readonly Entry[];
      readonly leaderCommit: Index;
      /** The leader's clock when it sent this; only with the planted bug "trust-the-clock". */
      readonly stamp?: Micros;
    }
  /**
   * `index`: on success the last position now known to match; on refusal the last position of the
   * follower's log.
   */
  | {
      readonly kind: 'append-result';
      readonly term: Term;
      readonly success: boolean;
      readonly index: Index;
      /** The stamp of the append-entries it answers; only with the planted bug "trust-the-clock". */
      readonly stamp?: Micros;
    };

export interface ClientRequest {
  readonly kind: 'request';
  readonly number: number;
  readonly op: Op;
}

export type Reply =
  | { readonly kind: 'result'; readonly number: number; readonly result: Result }
  | { readonly kind: 'not-leader'; readonly number: number; readonly leader: NodeId | null };

export type Message = PeerMessage | ClientRequest | Reply;

function opWords(op: Op): readonly number[] {
  switch (op.kind) {
    case 'read':
      return [0, KEYS.indexOf(op.key)];
    case 'write':
      return [1, KEYS.indexOf(op.key), op.value];
    case 'cas':
      return [2, KEYS.indexOf(op.key), op.from, op.to];
    default:
      return unreachable(op);
  }
}

function resultWords(result: Result): readonly number[] {
  switch (result.kind) {
    case 'read':
      return [0, result.value ?? 0];
    case 'written':
      return [1];
    case 'cas':
      return [2, result.swapped ? 1 : 0];
    default:
      return unreachable(result);
  }
}

function stampWords(stamp: Micros | undefined): readonly number[] {
  return stamp === undefined ? [] : [stamp];
}

/**
 * The message as unsigned 32-bit numbers, for the run's fingerprint. Part of every recorded run:
 * changing a word here changes every fingerprint. Entries are counted, not read. A key is its
 * place in KEYS, a value that was never written reads as 0, and a leader is its node id plus
 * one, so that 0 can mean "no leader". A stamp is a last word, there only when the message has one,
 * which is only with a planted bug: without one, the words are what they always were.
 */
export function messageWords(message: Message): readonly number[] {
  switch (message.kind) {
    case 'request-vote':
      return [1, message.term, message.lastLogIndex, message.lastLogTerm];
    case 'vote':
      return [2, message.term, message.granted ? 1 : 0];
    case 'append-entries':
      return [
        3,
        message.term,
        message.prevLogIndex,
        message.prevLogTerm,
        message.entries.length,
        message.leaderCommit,
        ...stampWords(message.stamp),
      ];
    case 'append-result':
      return [
        4,
        message.term,
        message.success ? 1 : 0,
        message.index,
        ...stampWords(message.stamp),
      ];
    case 'request':
      return [5, message.number, ...opWords(message.op)];
    case 'result':
      return [6, message.number, ...resultWords(message.result)];
    case 'not-leader':
      return [7, message.number, message.leader === null ? 0 : message.leader + 1];
    default:
      return unreachable(message);
  }
}
