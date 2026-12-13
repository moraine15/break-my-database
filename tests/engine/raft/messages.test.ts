import { describe, expect, it } from 'vitest';
import { messageWords } from '../../../src/engine/raft/messages.ts';
import type { Message } from '../../../src/engine/raft/messages.ts';
import { index, term } from '../../../src/engine/raft/types.ts';
import type { Entry } from '../../../src/engine/raft/types.ts';
import { n } from '../kernel/world.ts';

const noop = (at: number): Entry => ({ term: term(at), command: { kind: 'noop' } });

describe('message words', () => {
  it.each<[string, Message, number[]]>([
    [
      'a request for a vote',
      { kind: 'request-vote', term: term(3), lastLogIndex: index(7), lastLogTerm: term(2) },
      [1, 3, 7, 2],
    ],
    ['a granted vote', { kind: 'vote', term: term(3), granted: true }, [2, 3, 1]],
    ['a refused vote', { kind: 'vote', term: term(3), granted: false }, [2, 3, 0]],
    [
      'entries to append, counted and not read',
      {
        kind: 'append-entries',
        term: term(3),
        prevLogIndex: index(7),
        prevLogTerm: term(2),
        entries: [noop(3), noop(3)],
        leaderCommit: index(6),
      },
      [3, 3, 7, 2, 2, 6],
    ],
    [
      'an append that matched',
      { kind: 'append-result', term: term(3), success: true, index: index(9) },
      [4, 3, 1, 9],
    ],
    [
      'an append that was refused',
      { kind: 'append-result', term: term(3), success: false, index: index(4) },
      [4, 3, 0, 4],
    ],
    ['a read of y', { kind: 'request', number: 12, op: { kind: 'read', key: 'y' } }, [5, 12, 0, 1]],
    [
      'a write of x',
      { kind: 'request', number: 12, op: { kind: 'write', key: 'x', value: 197 } },
      [5, 12, 1, 0, 197],
    ],
    [
      'a compare-and-swap of z',
      { kind: 'request', number: 12, op: { kind: 'cas', key: 'z', from: 21, to: 198 } },
      [5, 12, 2, 2, 21, 198],
    ],
    [
      'the answer to a read',
      { kind: 'result', number: 12, result: { kind: 'read', value: 197 } },
      [6, 12, 0, 197],
    ],
    [
      'the answer to a read of a key never written',
      { kind: 'result', number: 12, result: { kind: 'read', value: null } },
      [6, 12, 0, 0],
    ],
    [
      'the answer to a write',
      { kind: 'result', number: 12, result: { kind: 'written' } },
      [6, 12, 1],
    ],
    [
      'the answer to a swap that happened',
      { kind: 'result', number: 12, result: { kind: 'cas', swapped: true } },
      [6, 12, 2, 1],
    ],
    [
      'the answer to a swap that did not',
      { kind: 'result', number: 12, result: { kind: 'cas', swapped: false } },
      [6, 12, 2, 0],
    ],
    ['a redirect to a known leader', { kind: 'not-leader', number: 12, leader: n(2) }, [7, 12, 3]],
    ['a redirect with no leader', { kind: 'not-leader', number: 12, leader: null }, [7, 12, 0]],
  ])('gives %s its words', (_name, message, words) => {
    expect(messageWords(message)).toEqual(words);
  });
});
