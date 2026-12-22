import { describe, expect, it } from 'vitest';
import type { Fault } from '../../../src/engine/kernel/faults.ts';
import { micros } from '../../../src/engine/kernel/units.ts';
import type { Message } from '../../../src/engine/raft/messages.ts';
import { index, term } from '../../../src/engine/raft/types.ts';
import {
  eventText,
  faultText,
  opText,
  resultText,
  seconds,
  seedText,
  traceLine,
} from '../../../src/engine/record/print.ts';
import type { TraceEvent } from '../../../src/engine/record/trace.ts';
import { n } from '../kernel/world.ts';

const at = micros;
const SERVERS = 5;
const line = (event: TraceEvent): string => traceLine(event, SERVERS);

const requestVote: Message = {
  kind: 'request-vote',
  term: term(1),
  lastLogIndex: index(0),
  lastLogTerm: term(0),
};

/** One event of the message kind, sent from n3 to n1 at 1 second, for the table of message texts. */
function sentWith(message: Message): TraceEvent {
  return {
    kind: 'sent',
    at: at(1_000_000),
    id: 5,
    from: n(2),
    to: n(0),
    message,
    arrivals: [at(1_010_000)],
  };
}

function faultLine(fault: Fault, applied = true): string {
  return line({ kind: 'fault', at: at(2_000_001), fault, applied });
}

describe('the text of a seed', () => {
  it('writes the low half as two groups of four upper-case hex digits when the high half is 0', () => {
    expect(seedText({ high: 0, low: 1 })).toBe('0000-0001');
    expect(seedText({ high: 0, low: 0x9c4107e2 })).toBe('9C41-07E2');
  });

  it('writes both halves when the high half is not 0', () => {
    expect(seedText({ high: 1, low: 2 })).toBe('0000-0001-0000-0002');
    expect(seedText({ high: 0xffffffff, low: 0xabcdef01 })).toBe('FFFF-FFFF-ABCD-EF01');
  });
});

describe('the text of an event without its time', () => {
  const led: TraceEvent = {
    kind: 'role',
    at: at(161_002),
    node: n(2),
    role: 'leader',
    term: term(1),
  };
  const restart: TraceEvent = {
    kind: 'fault',
    at: at(3_000_001),
    fault: { kind: 'restart', node: n(1) },
    applied: false,
  };
  const asked: TraceEvent = {
    kind: 'invoked',
    at: at(1_204_500),
    client: n(5),
    number: 7,
    op: { kind: 'write', key: 'x', value: 117 },
  };

  it('is the trace line after its time column', () => {
    for (const event of [led, restart, asked, sentWith(requestVote)]) {
      expect(line(event)).toBe(`${seconds(event.at).padStart(10)}  ${eventText(event, SERVERS)}`);
    }
    expect(eventText(led, SERVERS)).toBe('n3 is the leader of term 1');
    expect(eventText(restart, SERVERS)).toBe('fault: restart n2 (not applied)');
  });

  it("gives a fault's own words, which the line of the fault carries", () => {
    expect(faultText({ kind: 'isolate', node: n(2) }, SERVERS)).toBe('cut off n3');
    expect(faultText({ kind: 'partition', side: [n(4), n(2)] }, SERVERS)).toBe(
      'split n3 n5 | n1 n2 n4',
    );
    expect(faultLine({ kind: 'heal-all' })).toBe(
      `  2.000001  fault: ${faultText({ kind: 'heal-all' }, SERVERS)}`,
    );
  });

  it("gives an operation's words and a result's words, which a client's lines carry", () => {
    expect(opText({ kind: 'cas', key: 'z', from: 21, to: 198 })).toBe('z from 21 to 198');
    expect(resultText({ kind: 'read', value: null })).toBe('nothing written yet');
    expect(eventText(asked, SERVERS)).toBe(
      `c1 asks 7: ${opText({ kind: 'write', key: 'x', value: 117 })}`,
    );
  });
});

describe('seconds', () => {
  it('writes a time as seconds with six decimals', () => {
    expect(seconds(at(0))).toBe('0.000000');
    expect(seconds(at(1))).toBe('0.000001');
    expect(seconds(at(1_204_500))).toBe('1.204500');
    expect(seconds(at(120_000_000))).toBe('120.000000');
  });
});

describe('a line of the trace', () => {
  it('shows a message that was sent', () => {
    expect(
      line({
        kind: 'sent',
        at: at(152_000),
        id: 12,
        from: n(2),
        to: n(0),
        message: requestVote,
        arrivals: [at(158_431)],
      }),
    ).toBe('  0.152000  n3 -> n1  #12 request-vote term 1, log ends at 0 in term 0');
  });

  it('shows a message dropped on a cut link', () => {
    expect(
      line({
        kind: 'dropped',
        at: at(152_000),
        id: 13,
        from: n(2),
        to: n(0),
        message: { kind: 'vote', term: term(1), granted: true },
        why: 'link-cut',
      }),
    ).toBe('  0.152000  n3 -x n1  #13 vote term 1 granted (link cut)');
  });

  it('shows a message dropped by chaos', () => {
    expect(
      line({
        kind: 'dropped',
        at: at(152_000),
        id: 14,
        from: n(2),
        to: n(0),
        message: { kind: 'vote', term: term(1), granted: false },
        why: 'chaos',
      }),
    ).toBe('  0.152000  n3 -x n1  #14 vote term 1 refused (chaos)');
  });

  it('shows a message that arrived', () => {
    expect(
      line({
        kind: 'delivered',
        at: at(158_431),
        id: 12,
        from: n(2),
        to: n(0),
        message: requestVote,
      }),
    ).toBe('  0.158431  n3 => n1  #12 request-vote term 1, log ends at 0 in term 0');
  });

  it('shows a message lost to a server that is down', () => {
    expect(
      line({
        kind: 'lost',
        at: at(9_800_120),
        id: 88,
        from: n(2),
        to: n(4),
        message: {
          kind: 'append-entries',
          term: term(2),
          prevLogIndex: index(4),
          prevLogTerm: term(2),
          entries: [{ term: term(2), command: { kind: 'noop' } }],
          leaderCommit: index(4),
        },
        why: 'server-down',
        held: false,
      }),
    ).toBe(
      '  9.800120  n3 =x n5  #88 append-entries term 2, after 4 in term 2, 1 entry, commit 4 (server down)',
    );
  });

  it('shows a message held by a pause and then lost to a crash', () => {
    expect(
      line({
        kind: 'lost',
        at: at(1_500_001),
        id: 90,
        from: n(1),
        to: n(0),
        message: { kind: 'vote', term: term(4), granted: true },
        why: 'server-down',
        held: true,
      }),
    ).toBe('  1.500001  n2 =x n1  #90 vote term 4 granted (server down, held since a pause)');
  });

  it('shows a message lost on a link that was cut in flight', () => {
    expect(
      line({
        kind: 'lost',
        at: at(1_000),
        id: 3,
        from: n(0),
        to: n(1),
        message: requestVote,
        why: 'link-cut',
        held: false,
      }),
    ).toBe('  0.001000  n1 =x n2  #3 request-vote term 1, log ends at 0 in term 0 (link cut)');
  });

  it('shows a server becoming leader, follower or candidate', () => {
    expect(line({ kind: 'role', at: at(161_002), node: n(2), role: 'leader', term: term(1) })).toBe(
      '  0.161002  n3 is the leader of term 1',
    );
    expect(
      line({ kind: 'role', at: at(166_115), node: n(0), role: 'follower', term: term(1) }),
    ).toBe('  0.166115  n1 is a follower in term 1');
    expect(
      line({ kind: 'role', at: at(152_000), node: n(2), role: 'candidate', term: term(1) }),
    ).toBe('  0.152000  n3 is a candidate in term 1');
  });

  it('shows a fault, applied or not', () => {
    expect(faultLine({ kind: 'isolate', node: n(2) })).toBe('  2.000001  fault: cut off n3');
    expect(
      line({
        kind: 'fault',
        at: at(3_000_001),
        fault: { kind: 'restart', node: n(1) },
        applied: false,
      }),
    ).toBe('  3.000001  fault: restart n2 (not applied)');
  });

  it('shows a client asking and hearing', () => {
    expect(
      line({
        kind: 'invoked',
        at: at(1_204_500),
        client: n(5),
        number: 7,
        op: { kind: 'write', key: 'x', value: 117 },
      }),
    ).toBe('  1.204500  c1 asks 7: write x = 117');
    expect(
      line({
        kind: 'completed',
        at: at(1_229_816),
        client: n(5),
        number: 7,
        result: { kind: 'written' },
      }),
    ).toBe('  1.229816  c1 hears 7: written');
  });

  it('numbers clients from the first id after the servers', () => {
    expect(
      line({
        kind: 'invoked',
        at: at(5),
        client: n(8),
        number: 1,
        op: { kind: 'read', key: 'z' },
      }),
    ).toBe('  0.000005  c4 asks 1: read z');
  });

  it('shows a broken rule', () => {
    expect(
      line({
        kind: 'violation',
        at: at(12_400_000),
        invariant: 'one-leader-per-term',
        detail: 'n2 and n4 both led term 7',
      }),
    ).toBe(' 12.400000  VIOLATION one leader per term: n2 and n4 both led term 7');
  });

  it('names each of the five rules in words', () => {
    const rule = (invariant: Extract<TraceEvent, { kind: 'violation' }>['invariant']): string =>
      line({ kind: 'violation', at: at(0), invariant, detail: 'd' });
    expect(rule('one-leader-per-term')).toContain('VIOLATION one leader per term: d');
    expect(rule('log-matching')).toContain('VIOLATION log matching: d');
    expect(rule('state-machine-safety')).toContain('VIOLATION state machine safety: d');
    expect(rule('leader-completeness')).toContain('VIOLATION leader completeness: d');
    expect(rule('acknowledged-write-kept')).toContain('VIOLATION acknowledged write kept: d');
  });
});

describe('the words of a message', () => {
  const words = (message: Message): string =>
    line(sentWith(message)).slice('  1.000000  n3 -> n1  #5 '.length);

  it('says how a vote was answered', () => {
    expect(words({ kind: 'vote', term: term(3), granted: true })).toBe('vote term 3 granted');
    expect(words({ kind: 'vote', term: term(3), granted: false })).toBe('vote term 3 refused');
  });

  it('asks for a vote with where the log ends', () => {
    expect(
      words({
        kind: 'request-vote',
        term: term(3),
        lastLogIndex: index(7),
        lastLogTerm: term(2),
      }),
    ).toBe('request-vote term 3, log ends at 7 in term 2');
  });

  it('counts the entries of an append, in the singular for one', () => {
    const append = (count: number): Message => ({
      kind: 'append-entries',
      term: term(3),
      prevLogIndex: index(7),
      prevLogTerm: term(2),
      entries: Array.from({ length: count }, () => ({ term: term(3), command: { kind: 'noop' } })),
      leaderCommit: index(6),
    });
    expect(words(append(2))).toBe('append-entries term 3, after 7 in term 2, 2 entries, commit 6');
    expect(words(append(1))).toBe('append-entries term 3, after 7 in term 2, 1 entry, commit 6');
    expect(words(append(0))).toBe('append-entries term 3, after 7 in term 2, 0 entries, commit 6');
  });

  it('answers an append with a match or a refusal', () => {
    expect(words({ kind: 'append-result', term: term(3), success: true, index: index(9) })).toBe(
      'append-result term 3 matches to 9',
    );
    expect(words({ kind: 'append-result', term: term(3), success: false, index: index(4) })).toBe(
      'append-result term 3 refused, log ends at 4',
    );
  });

  it('writes each kind of request', () => {
    expect(words({ kind: 'request', number: 12, op: { kind: 'read', key: 'y' } })).toBe(
      'request 12: read y',
    );
    expect(
      words({ kind: 'request', number: 12, op: { kind: 'write', key: 'x', value: 197 } }),
    ).toBe('request 12: write x = 197');
    expect(
      words({ kind: 'request', number: 12, op: { kind: 'cas', key: 'z', from: 21, to: 198 } }),
    ).toBe('request 12: z from 21 to 198');
  });

  it('writes each kind of result', () => {
    expect(words({ kind: 'result', number: 12, result: { kind: 'read', value: 197 } })).toBe(
      'result 12: 197',
    );
    expect(words({ kind: 'result', number: 12, result: { kind: 'read', value: null } })).toBe(
      'result 12: nothing written yet',
    );
    expect(words({ kind: 'result', number: 12, result: { kind: 'written' } })).toBe(
      'result 12: written',
    );
    expect(words({ kind: 'result', number: 12, result: { kind: 'cas', swapped: true } })).toBe(
      'result 12: swapped',
    );
    expect(words({ kind: 'result', number: 12, result: { kind: 'cas', swapped: false } })).toBe(
      'result 12: not swapped',
    );
  });

  it('says who the leader is when it is known', () => {
    expect(words({ kind: 'not-leader', number: 12, leader: n(2) })).toBe('not the leader, try n3');
    expect(words({ kind: 'not-leader', number: 12, leader: null })).toBe('not the leader');
  });
});

describe('the text of a fault', () => {
  it('writes the nine kinds', () => {
    expect(faultLine({ kind: 'cut-link', a: n(0), b: n(1) })).toContain(
      'fault: cut the link n1-n2',
    );
    expect(faultLine({ kind: 'isolate', node: n(2) })).toContain('fault: cut off n3');
    expect(faultLine({ kind: 'crash', node: n(1) })).toContain('fault: crash n2');
    expect(faultLine({ kind: 'restart', node: n(1) })).toContain('fault: restart n2');
    expect(faultLine({ kind: 'pause', node: n(1), forMicros: at(500_000) })).toContain(
      'fault: pause n2 for 0.500000 s',
    );
    expect(faultLine({ kind: 'clock-rate', node: n(1), partsPerMillion: 2_000_000 })).toContain(
      'fault: clock of n2 at 2 times true speed',
    );
    expect(faultLine({ kind: 'slow-link', a: n(0), b: n(1), extraMicros: at(200_000) })).toContain(
      'fault: slow the link n1-n2 by 0.200000 s',
    );
    expect(faultLine({ kind: 'heal-all' })).toContain('fault: heal all');
  });

  it('writes a clock as an exact factor of true speed, with no zeros at its end', () => {
    for (const [partsPerMillion, factor] of [
      [250_000, '0.25'],
      [1_000_000, '1'],
      [1_050_000, '1.05'],
      [999_999, '0.999999'],
      [1_000_001, '1.000001'],
      [3_500_000, '3.5'],
      [4_000_000, '4'],
    ] as const) {
      expect(faultText({ kind: 'clock-rate', node: n(2), partsPerMillion }, SERVERS)).toBe(
        `clock of n3 at ${factor} times true speed`,
      );
    }
  });

  it('writes a partition as the side and then the rest, each in ascending order', () => {
    expect(faultLine({ kind: 'partition', side: [n(1), n(0)] })).toContain(
      'fault: split n1 n2 | n3 n4 n5',
    );
    expect(faultLine({ kind: 'partition', side: [n(4), n(2)] })).toContain(
      'fault: split n3 n5 | n1 n2 n4',
    );
  });

  it('refuses to write a partition of a cluster of more than 16 servers', () => {
    const fault: Fault = { kind: 'partition', side: [n(0)] };
    expect(() => traceLine({ kind: 'fault', at: at(1), fault, applied: true }, 17)).toThrow(
      'a cluster has 16 servers at most',
    );
  });
});
