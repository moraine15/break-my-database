import { assert, unreachable } from '../assert.ts';
import type { InvariantName } from '../check/invariants.ts';
import type { Fault } from '../kernel/faults.ts';
import type { Seed } from '../kernel/rng.ts';
import { MAX_NODES, nodeId } from '../kernel/units.ts';
import type { Micros, NodeId } from '../kernel/units.ts';
import type { Op, Result } from '../kv/store.ts';
import type { Message } from '../raft/messages.ts';
import type { TraceEvent } from './trace.ts';

const MICROS_PER_SECOND = 1_000_000;
/** A clock that keeps true time runs at this many parts per million. */
const PARTS = 1_000_000;

/** A 32-bit word as eight upper-case hex digits in two groups of four: 2621507554 is "9C41-07E2". */
function hexGroups(word: number): string {
  const digits = word.toString(16).toUpperCase().padStart(8, '0');
  return `${digits.slice(0, 4)}-${digits.slice(4)}`;
}

/**
 * A seed as people read it and run links carry it: the low half alone ("9C41-07E2") when the high
 * half is 0, and both halves ("0000-0001-0000-0002") otherwise.
 */
export function seedText(seed: Seed): string {
  return seed.high === 0 ? hexGroups(seed.low) : `${hexGroups(seed.high)}-${hexGroups(seed.low)}`;
}

/** A time as seconds with six decimals: 1204500 is "1.204500". */
export function seconds(time: Micros): string {
  const fraction = time % MICROS_PER_SECOND;
  const whole = (time - fraction) / MICROS_PER_SECOND;
  return `${String(whole)}.${String(fraction).padStart(6, '0')}`;
}

/** A server is n1, n2, ...; a client, whose id comes after the servers', is c1, c2, .... */
function name(node: NodeId, servers: number): string {
  return node < servers ? `n${String(node + 1)}` : `c${String(node - servers + 1)}`;
}

/** What a client asked for: "write x = 21", "read y", "x from 21 to 37". */
export function opText(op: Op): string {
  switch (op.kind) {
    case 'read':
      return `read ${op.key}`;
    case 'write':
      return `write ${op.key} = ${String(op.value)}`;
    case 'cas':
      return `${op.key} from ${String(op.from)} to ${String(op.to)}`;
    default:
      return unreachable(op);
  }
}

/** What a client heard back: "37", "nothing written yet", "written", "swapped". */
export function resultText(result: Result): string {
  switch (result.kind) {
    case 'read':
      return result.value === null ? 'nothing written yet' : String(result.value);
    case 'written':
      return 'written';
    case 'cas':
      return result.swapped ? 'swapped' : 'not swapped';
    default:
      return unreachable(result);
  }
}

/** A message in words. A planted bug's stamp is left out: the line reads the same with or without it. */
function messageText(message: Message, servers: number): string {
  switch (message.kind) {
    case 'request-vote':
      return `request-vote term ${String(message.term)}, log ends at ${String(message.lastLogIndex)} in term ${String(message.lastLogTerm)}`;
    case 'vote':
      return `vote term ${String(message.term)} ${message.granted ? 'granted' : 'refused'}`;
    case 'append-entries': {
      const count = message.entries.length;
      const entries = `${String(count)} ${count === 1 ? 'entry' : 'entries'}`;
      return `append-entries term ${String(message.term)}, after ${String(message.prevLogIndex)} in term ${String(message.prevLogTerm)}, ${entries}, commit ${String(message.leaderCommit)}`;
    }
    case 'append-result':
      return message.success
        ? `append-result term ${String(message.term)} matches to ${String(message.index)}`
        : `append-result term ${String(message.term)} refused, log ends at ${String(message.index)}`;
    case 'request':
      return `request ${String(message.number)}: ${opText(message.op)}`;
    case 'result':
      return `result ${String(message.number)}: ${resultText(message.result)}`;
    case 'not-leader':
      return message.leader === null
        ? 'not the leader'
        : `not the leader, try ${name(message.leader, servers)}`;
    default:
      return unreachable(message);
  }
}

/** Server ids in ascending order, as names. */
function names(nodes: readonly NodeId[], servers: number): string {
  return [...nodes]
    .sort((a, b) => a - b)
    .map((node) => name(node, servers))
    .join(' ');
}

/** A clock's rate as a factor of true speed, written exactly: 250000 ppm is "0.25". */
function timesTrueSpeed(partsPerMillion: number): string {
  const fraction = partsPerMillion % PARTS;
  const whole = String((partsPerMillion - fraction) / PARTS);
  return fraction === 0
    ? whole
    : `${whole}.${String(fraction).padStart(6, '0').replace(/0+$/, '')}`;
}

/** A fault in words: "cut off n3", "split n1 n2 | n3 n4 n5", "heal all". */
export function faultText(fault: Fault, servers: number): string {
  switch (fault.kind) {
    case 'cut-link':
      return `cut the link ${name(fault.a, servers)}-${name(fault.b, servers)}`;
    case 'isolate':
      return `cut off ${name(fault.node, servers)}`;
    case 'partition': {
      // The other side is whoever the given side leaves out.
      const rest: NodeId[] = [];
      assert(servers <= MAX_NODES, 'a cluster has 16 servers at most');
      // One turn per server: 16 at most.
      for (let node = 0; node < servers; node += 1) {
        const id = nodeId(node);
        if (!fault.side.includes(id)) {
          rest.push(id);
        }
      }
      return `split ${names(fault.side, servers)} | ${names(rest, servers)}`;
    }
    case 'crash':
      return `crash ${name(fault.node, servers)}`;
    case 'restart':
      return `restart ${name(fault.node, servers)}`;
    case 'pause':
      return `pause ${name(fault.node, servers)} for ${seconds(fault.forMicros)} s`;
    case 'clock-rate':
      return `clock of ${name(fault.node, servers)} at ${timesTrueSpeed(fault.partsPerMillion)} times true speed`;
    case 'slow-link':
      return `slow the link ${name(fault.a, servers)}-${name(fault.b, servers)} by ${seconds(fault.extraMicros)} s`;
    case 'heal-all':
      return 'heal all';
    default:
      return unreachable(fault);
  }
}

/** A rule's name in words: "one leader per term" for one-leader-per-term. */
export function invariantWords(invariant: InvariantName): string {
  switch (invariant) {
    case 'one-leader-per-term':
      return 'one leader per term';
    case 'log-matching':
      return 'log matching';
    case 'state-machine-safety':
      return 'state machine safety';
    case 'leader-completeness':
      return 'leader completeness';
    case 'acknowledged-write-kept':
      return 'acknowledged write kept';
    default:
      return unreachable(invariant);
  }
}

/** One event in words: its line of the trace without the time column. */
export function eventText(event: TraceEvent, servers: number): string {
  switch (event.kind) {
    case 'sent':
    case 'dropped':
    case 'delivered':
    case 'lost': {
      // -> sent, -x refused at the send, => arrived, =x lost on the way.
      const arrow = { sent: '->', dropped: '-x', delivered: '=>', lost: '=x' }[event.kind];
      const route = `${name(event.from, servers)} ${arrow} ${name(event.to, servers)}`;
      const text = `#${String(event.id)} ${messageText(event.message, servers)}`;
      if (event.kind === 'dropped') {
        const { why } = event;
        switch (why) {
          case 'chaos':
            return `${route}  ${text} (chaos)`;
          case 'link-cut':
            return `${route}  ${text} (link cut)`;
          default:
            return unreachable(why);
        }
      }
      if (event.kind === 'lost') {
        const { why } = event;
        switch (why) {
          case 'server-down':
            // A held message is lost when the pause ends, which may be long after the crash.
            return `${route}  ${text} (server down${event.held ? ', held since a pause' : ''})`;
          case 'link-cut':
            return `${route}  ${text} (link cut)`;
          default:
            return unreachable(why);
        }
      }
      return `${route}  ${text}`;
    }
    case 'role': {
      const who = name(event.node, servers);
      const term = String(event.term);
      switch (event.role) {
        case 'leader':
          return `${who} is the leader of term ${term}`;
        case 'follower':
          return `${who} is a follower in term ${term}`;
        case 'candidate':
          return `${who} is a candidate in term ${term}`;
        default:
          return unreachable(event.role);
      }
    }
    case 'fault':
      return `fault: ${faultText(event.fault, servers)}${event.applied ? '' : ' (not applied)'}`;
    case 'invoked':
      return `${name(event.client, servers)} asks ${String(event.number)}: ${opText(event.op)}`;
    case 'completed':
      return `${name(event.client, servers)} hears ${String(event.number)}: ${resultText(event.result)}`;
    case 'violation':
      return `VIOLATION ${invariantWords(event.invariant)}: ${event.detail}`;
    default:
      return unreachable(event);
  }
}

/** One event as one line of text. `servers` tells a server (n1, n2, ...) from a client (c1, c2, ...). */
export function traceLine(event: TraceEvent, servers: number): string {
  return `${seconds(event.at).padStart(10)}  ${eventText(event, servers)}`;
}
