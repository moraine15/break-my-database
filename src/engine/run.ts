import { assert, unreachable } from './assert.ts';
import { explain } from './check/explain.ts';
import type { Explanation } from './check/explain.ts';
import { createInvariants } from './check/invariants.ts';
import type { InvariantsSnapshot, ServerView, Violation } from './check/invariants.ts';
import { checkLinearizable } from './check/linearizable.ts';
import type { Linearizability } from './check/linearizable.ts';
import {
  BACKOFF,
  REQUEST_TIMEOUT,
  startClient,
  stepClient,
  THINK_MAX,
  THINK_MIN,
} from './clients/client.ts';
import type { Client, ClientStepped } from './clients/client.ts';
import { createHistory } from './clients/history.ts';
import type { HistorySnapshot, Operation } from './clients/history.ts';
import { chaosSchedule } from './kernel/chaos.ts';
import { checkInterventions, MAX_INTERVENTIONS } from './kernel/faults.ts';
import type { Fault, Intervention, InterventionsProblem } from './kernel/faults.ts';
import { createFingerprint } from './kernel/fingerprint.ts';
import type { Seed } from './kernel/rng.ts';
import { createSim, MAX_EVENTS, MAX_RUN_MICROS } from './kernel/sim.ts';
import type { InjectResult, SimSnapshot } from './kernel/sim.ts';
import { micros, nodeId } from './kernel/units.ts';
import type { Micros, NodeId } from './kernel/units.ts';
import { PLANTED_BUGS } from './raft/bugs.ts';
import type { PlantedBug } from './raft/bugs.ts';
import { lastIndex } from './raft/log.ts';
import { messageWords } from './raft/messages.ts';
import type { Message } from './raft/messages.ts';
import { blankSaved, boot, step } from './raft/step.ts';
import { index } from './raft/types.ts';
import type { Effect, Index, Input, Role, Saved, Server, Stepped, Term } from './raft/types.ts';
import { createTrace } from './record/trace.ts';
import type { TraceEvent, TraceSnapshot } from './record/trace.ts';

// The one place that touches the kernel: it takes an event, hands it to the server or client it
// belongs to, carries out what that node asked for, records it, and asks the invariants whether
// a rule broke.

export const ENGINE_VERSION = 1;
export const SERVERS = 5;
export const CLIENTS = 4;
export const HEARTBEAT = 50_000;
export const ELECTION_MIN = 150_000;
export const ELECTION_MAX = 300_000;
/**
 * Faults a run takes from outside with the schedule on: the rest of the kernel's 256 is
 * MAX_CHAOS_FAULTS, for the schedule. With the schedule off a run takes all 256.
 */
export const MAX_OUTSIDE_FAULTS = 160;

export { PLANTED_BUGS };
export type { PlantedBug };

/**
 * The two kinds of chaos. `messages`: the network loses, doubles and delays messages at random.
 * `schedule`: the faults `chaosSchedule` makes from the seed alone are in the run from its start.
 */
export interface Chaos {
  readonly messages: boolean;
  readonly schedule: boolean;
}

export const CALM: Chaos = { messages: false, schedule: false };
export const CHAOS: Chaos = { messages: true, schedule: true };

export interface RunDescription {
  readonly engineVersion: number;
  /** The mistake every server makes on purpose (raft/bugs.ts); null for the correct code. */
  readonly plantedBug: PlantedBug | null;
  readonly chaos: Chaos;
  readonly seed: Seed;
  readonly interventions: readonly Intervention[];
}

export interface RunOptions {
  /** False: nothing is recorded for the trace, and `trace()` stays empty. Faster. */
  readonly trace: boolean;
}

export type DescriptionProblem =
  | InterventionsProblem
  | 'a seed is two unsigned 32-bit numbers'
  | 'an engine version is a whole number from 1'
  | 'no such planted bug'
  | 'chaos is two switches, messages and schedule'
  | 'a fault happens at a whole microsecond inside the run'
  | 'a run takes 160 faults from outside with the schedule on, 256 with it off';

type DescriptionCheck =
  { readonly ok: true } | { readonly ok: false; readonly reason: DescriptionProblem };

const WORD_MAX = 0xffff_ffff;

function isWord(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= WORD_MAX;
}

function refuse(reason: DescriptionProblem): DescriptionCheck {
  return { ok: false, reason };
}

// A description from outside may hold anything where its type promises these.
function isPlantedBug(value: unknown): boolean {
  return value === null || PLANTED_BUGS.some((name) => name === value);
}

function isChaos(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'messages' in value &&
    'schedule' in value &&
    typeof value.messages === 'boolean' &&
    typeof value.schedule === 'boolean'
  );
}

/** An object with a time and a fault object; checkInterventions looks at the fault itself. */
function isIntervention(value: unknown): value is Intervention {
  return (
    typeof value === 'object' &&
    value !== null &&
    'at' in value &&
    'fault' in value &&
    typeof value.at === 'number' &&
    typeof value.fault === 'object' &&
    value.fault !== null
  );
}

/** The most faults a run takes from outside: the schedule's room is theirs when it is off. */
function outsideLimit(chaos: Chaos): number {
  return chaos.schedule ? MAX_OUTSIDE_FAULTS : MAX_INTERVENTIONS;
}

/** For a description from outside, such as a run link. Never throws. */
export function checkDescription(description: RunDescription): DescriptionCheck {
  const { seed, engineVersion, plantedBug, chaos, interventions } = description;
  if (!isWord(seed.high) || !isWord(seed.low)) {
    return refuse('a seed is two unsigned 32-bit numbers');
  }
  if (!Number.isSafeInteger(engineVersion) || engineVersion < 1) {
    return refuse('an engine version is a whole number from 1');
  }
  if (!isPlantedBug(plantedBug)) {
    return refuse('no such planted bug');
  }
  if (!isChaos(chaos)) {
    return refuse('chaos is two switches, messages and schedule');
  }
  if (interventions.length > outsideLimit(chaos)) {
    return refuse('a run takes 160 faults from outside with the schedule on, 256 with it off');
  }
  // The kernel trusts a fault's time. A for..of gives a hole in the list as undefined (a
  // structured clone keeps holes), and an entry that is not a fault at a time is refused with it.
  // At most MAX_INTERVENTIONS turns: the list's length was checked above.
  for (const intervention of interventions as readonly unknown[]) {
    if (!isIntervention(intervention)) {
      return refuse('a fault happens at a whole microsecond inside the run');
    }
    const { at } = intervention;
    if (!Number.isSafeInteger(at) || at < 0 || at >= MAX_RUN_MICROS) {
      return refuse('a fault happens at a whole microsecond inside the run');
    }
  }
  const check = checkInterventions(interventions, SERVERS);
  return check.ok ? { ok: true } : refuse(check.reason);
}

export interface ServerNow {
  readonly node: NodeId;
  readonly state: Role | 'crashed';
  /** A crashed server's is the one on its disk. */
  readonly term: Term;
  readonly logLength: number;
  /** 0 for a crashed server. */
  readonly commitIndex: Index;
  /** Its own clock now. */
  readonly clock: Micros;
}
export type ClusterView = readonly ServerNow[];

/** What the invariants saw broken, and whether one order of the operations explains every answer. */
export interface Verdict {
  readonly violations: readonly Violation[];
  readonly linearizable: Linearizability;
  /** Exactly when `linearizable` is a violation: it in one sentence. */
  readonly explanation: Explanation | null;
}

/** The checker's answer for a history of `length` events, in a run that was over or not. */
interface Checked {
  readonly length: number;
  readonly over: boolean;
  readonly linearizable: Linearizability;
  readonly explanation: Explanation | null;
}

/** What the kernel carries: a message, numbered from 1 in the order it was sent. */
interface Packet {
  readonly id: number;
  readonly message: Message;
}

/**
 * Everything a run holds. Servers, clients and saved states are values that never change, so it
 * shares them. Its cost grows with the run (the trace, the history and the invariants' tables
 * are kept or copied), and only the Lab's time travel takes one.
 */
export interface RunSnapshot {
  readonly sim: SimSnapshot<Packet, Saved>;
  readonly servers: readonly (Server | null)[];
  readonly clients: readonly Client[];
  readonly trace: TraceSnapshot;
  readonly history: HistorySnapshot;
  readonly invariants: InvariantsSnapshot;
  readonly recorded: readonly Intervention[];
  readonly nextPacket: number;
}

export interface Run {
  now(): Micros;
  events(): number;
  /** 120 virtual seconds or 60,000 events. */
  finished(): boolean;
  /** Why it finished; undefined while it runs. */
  ending(): 'time' | 'events' | undefined;
  /** Exactly one event and what the nodes did about it; false when the run is over. */
  step(): boolean;
  /** Stops after the first event at or past `time`, or at the end. */
  runUntil(time: Micros): void;
  /** Takes effect at now + 1; recorded in the description. */
  inject(fault: Fault): InjectResult;
  /** Enough to replay this run exactly. */
  description(): RunDescription;
  /** The trace as it stands: it grows as the run goes on and a restore replaces it, so ask again. */
  trace(): readonly TraceEvent[];
  operations(): readonly Operation[];
  cluster(): ClusterView;
  /**
   * Runs the checker if the history has grown since the last call; otherwise its answer then. The
   * explanation is told whether the run is over: only then can it say that no later read saw a
   * write.
   */
  verdict(): Verdict;
  /** The rules seen broken so far, as a copy, without running the checker: cheap to ask often. */
  violations(): readonly Violation[];
  fingerprint(): number;
  snapshot(): RunSnapshot;
  restore(snapshot: RunSnapshot): void;
}

// Timer ids in the kernel: a server's two, and a client's one.
const ELECTION_TIMER = 0;
const HEARTBEAT_TIMER = 1;
const CLIENT_TIMER = 0;

const NO_POSITIONS: readonly Index[] = [];

/**
 * The schedule and the faults from outside as one list in time order, the schedule's first at an
 * equal time. The schedule is in the queue from the start in a live run and in its replay alike,
 * so a fault injected at the instant of a scheduled one comes after it in both (decision 0008).
 * The shrinker lists a schedule with this too, so its list is the order a run uses.
 * At most MAX_INTERVENTIONS turns.
 */
export function withSchedule(
  schedule: readonly Intervention[],
  outside: readonly Intervention[],
): Intervention[] {
  const merged: Intervention[] = [];
  let fromSchedule = 0;
  let fromOutside = 0;
  for (let turn = 0; turn < schedule.length + outside.length; turn += 1) {
    const scheduled = schedule[fromSchedule];
    const given = outside[fromOutside];
    if (scheduled !== undefined && (given === undefined || scheduled.at <= given.at)) {
      merged.push(scheduled);
      fromSchedule += 1;
    } else if (given !== undefined) {
      merged.push(given);
      fromOutside += 1;
    }
  }
  return merged;
}

/** A fault from outside as a copy, so a caller that changes its own object later changes nothing here. */
function copied(fault: Fault): Fault {
  return fault.kind === 'partition' ? { ...fault, side: fault.side.slice() } : { ...fault };
}

/** Asserts that `checkDescription` accepts the description: check one from outside first. */
export function createRun(description: RunDescription, options: RunOptions = { trace: true }): Run {
  const checked = checkDescription(description);
  assert(checked.ok, 'a run is made from a description that was checked');
  const { plantedBug, seed } = description;
  // A copy, so a caller that changes its own object later changes nothing here.
  const chaos: Chaos = {
    messages: description.chaos.messages,
    schedule: description.chaos.schedule,
  };
  const tracing = options.trace;
  const schedule = chaos.schedule ? chaosSchedule(seed, SERVERS, micros(MAX_RUN_MICROS)) : [];
  const outsideMost = outsideLimit(chaos);
  // At most MAX_INTERVENTIONS turns.
  const outside = description.interventions.map(({ at, fault }) => ({ at, fault: copied(fault) }));

  // One fingerprint, set back to its start for each message, so a digest makes no new object.
  const words = createFingerprint();
  const blankWords = words.value();
  const sim = createSim<Packet, Saved>({
    seed,
    servers: SERVERS,
    clients: CLIENTS,
    chaos: chaos.messages,
    blankDisk: blankSaved(),
    digest(packet) {
      words.restore(blankWords);
      // Seven words at most.
      for (const word of messageWords(packet.message)) {
        words.add(word);
      }
      return words.value();
    },
    interventions: withSchedule(schedule, outside),
  });
  const trace = createTrace();
  const history = createHistory();
  const invariants = createInvariants(SERVERS);

  // By node id; null while the server is crashed: its state is gone, only its disk is left.
  let servers: (Server | null)[] = Array.from({ length: SERVERS }, () => null);
  // By node id minus SERVERS.
  let clients: Client[] = [];
  // The faults from outside, with their times, in the order they take effect. The kernel also
  // holds the schedule's; a description lists only these.
  let recorded: Intervention[] = outside.slice();
  let nextPacket = 1;
  // The checker's last answer, kept until the history grows; a restore forgets it.
  let answered: Checked | null = null;
  // The log positions of the writes a server acknowledged in the step being carried out. One
  // array for the whole run: the invariants read it and keep nothing of it.
  const acknowledged: Index[] = [];

  function serverAt(node: NodeId): Server {
    const server = servers[node];
    assert(server !== null && server !== undefined, 'a server that is down has no state');
    return server;
  }

  function clientAt(node: NodeId): Client {
    const client = clients[node - SERVERS];
    assert(client !== undefined, 'no such client');
    return client;
  }

  // What the invariants may know of a server: itself while it is up, its disk while it is down.
  function view(node: NodeId): ServerView {
    const server = servers[node];
    return server === null || server === undefined
      ? { up: false, log: sim.read(node).log }
      : {
          up: true,
          role: server.role,
          term: server.term,
          log: server.log,
          commitIndex: server.commitIndex,
        };
  }

  function check(node: NodeId, positions: readonly Index[]): void {
    const at = sim.now();
    // The invariants keep their own list of what broke, for the verdict.
    const broken = invariants.check(at, node, view, positions);
    if (!tracing) {
      return;
    }
    // One violation per rule at most: five turns.
    for (const { invariant, detail } of broken) {
      trace.add({ kind: 'violation', at, invariant, detail });
    }
  }

  function send(from: NodeId, to: NodeId, message: Message): void {
    const id = nextPacket;
    nextPacket += 1;
    const sent = sim.send(from, to, { id, message });
    if (!tracing) {
      return;
    }
    const at = sim.now();
    if (sent.kind === 'sent') {
      trace.add({ kind: 'sent', at, id, from, to, message, arrivals: sent.arrivals });
    } else {
      trace.add({ kind: 'dropped', at, id, from, to, message, why: sent.why });
    }
  }

  // In list order, one turn per effect.
  function carryOut(node: NodeId, effects: readonly Effect[]): void {
    acknowledged.length = 0;
    for (const effect of effects) {
      switch (effect.kind) {
        case 'save':
          // Figure 2: on stable storage before anything after it, so no message leaves first; a
          // save not marked safe (only a planted bug asks for one) is written, not yet safe.
          sim.write(node, effect.saved);
          if (effect.safe) {
            sim.sync(node);
          }
          break;
        case 'send':
          send(node, effect.to, effect.message);
          break;
        case 'answer': {
          const { client, number, result } = effect;
          send(node, client, { kind: 'result', number, result });
          // An answer without an entry (only a planted bug gives one) has no position to keep.
          if (
            effect.index !== null &&
            (result.kind === 'written' || (result.kind === 'cas' && result.swapped))
          ) {
            acknowledged.push(effect.index);
          }
          break;
        }
        case 'redirect':
          send(node, effect.client, {
            kind: 'not-leader',
            number: effect.number,
            leader: effect.leader,
          });
          break;
        case 'set-timer':
          if (effect.timer === 'election') {
            const after = sim.random('timers').between(ELECTION_MIN, ELECTION_MAX);
            sim.setTimer(node, ELECTION_TIMER, micros(after));
          } else {
            sim.setTimer(node, HEARTBEAT_TIMER, micros(HEARTBEAT));
          }
          break;
        case 'cancel-timer':
          sim.cancelTimer(node, effect.timer === 'election' ? ELECTION_TIMER : HEARTBEAT_TIMER);
          break;
        default:
          unreachable(effect);
      }
    }
  }

  /** `before` is null for a server that has just booted. */
  function settle(node: NodeId, before: Server | null, stepped: Stepped): void {
    const { server } = stepped;
    servers[node] = server;
    if (tracing && (before?.role !== server.role || before.term !== server.term)) {
      trace.add({ kind: 'role', at: sim.now(), node, role: server.role, term: server.term });
    }
    carryOut(node, stepped.effects);
    check(node, acknowledged);
  }

  function bootServer(node: NodeId): void {
    settle(node, null, boot(node, SERVERS, sim.read(node), plantedBug, sim.clock(node)));
  }

  function stepServer(node: NodeId, input: Input): void {
    const before = serverAt(node);
    settle(node, before, step(before, input, sim.clock(node)));
  }

  // One turn per effect.
  function settleClient(node: NodeId, stepped: ClientStepped): void {
    clients[node - SERVERS] = stepped.client;
    const at = sim.now();
    for (const effect of stepped.effects) {
      switch (effect.kind) {
        case 'send':
          send(node, effect.to, effect.request);
          break;
        case 'set-timer': {
          const wait = effect.wait;
          const after =
            wait === 'think'
              ? sim.random('clients').between(THINK_MIN, THINK_MAX)
              : wait === 'timeout'
                ? REQUEST_TIMEOUT
                : BACKOFF;
          sim.setTimer(node, CLIENT_TIMER, micros(after));
          break;
        }
        case 'invoked':
          history.invoked(at, node, effect.number, effect.op);
          if (tracing) {
            trace.add({ kind: 'invoked', at, client: node, number: effect.number, op: effect.op });
          }
          break;
        case 'completed':
          history.completed(at, node, effect.number, effect.result);
          if (tracing) {
            trace.add({
              kind: 'completed',
              at,
              client: node,
              number: effect.number,
              result: effect.result,
            });
          }
          break;
        default:
          unreachable(effect);
      }
    }
  }

  // A reply goes to a client; a request or a peer message goes to a server.
  function deliver(from: NodeId, to: NodeId, message: Message): void {
    if (message.kind === 'result' || message.kind === 'not-leader') {
      assert(to >= SERVERS, 'a message for the wrong kind of node');
      const input = { kind: 'reply', from, reply: message } as const;
      settleClient(to, stepClient(clientAt(to), input, sim.random('clients')));
      return;
    }
    assert(to < SERVERS, 'a message for the wrong kind of node');
    stepServer(
      to,
      message.kind === 'request'
        ? { kind: 'request', from, request: message }
        : { kind: 'message', from, message },
    );
  }

  function stepOnce(): boolean {
    const occurrence = sim.step();
    if (occurrence === undefined) {
      assert(sim.finished(), 'a run with clients always has something to do');
      return false;
    }
    switch (occurrence.kind) {
      case 'delivered': {
        const { at, from, to, message: packet } = occurrence;
        if (tracing) {
          trace.add({ kind: 'delivered', at, id: packet.id, from, to, message: packet.message });
        }
        deliver(from, to, packet.message);
        return true;
      }
      case 'lost': {
        if (tracing) {
          const { at, from, to, message: packet, why, held } = occurrence;
          const { id, message } = packet;
          trace.add({ kind: 'lost', at, id, from, to, message, why, held });
        }
        return true;
      }
      case 'timer': {
        const { node, timer } = occurrence;
        if (node < SERVERS) {
          assert(timer === ELECTION_TIMER || timer === HEARTBEAT_TIMER, 'a server has two timers');
          stepServer(node, {
            kind: 'timer',
            timer: timer === ELECTION_TIMER ? 'election' : 'heartbeat',
          });
        } else {
          assert(timer === CLIENT_TIMER, 'a client has one timer');
          settleClient(node, stepClient(clientAt(node), { kind: 'timer' }, sim.random('clients')));
        }
        return true;
      }
      case 'fault': {
        const { at, fault, applied } = occurrence;
        if (tracing) {
          trace.add({ kind: 'fault', at, fault, applied });
        }
        if (applied && fault.kind === 'crash') {
          servers[fault.node] = null;
          check(fault.node, NO_POSITIONS);
        } else if (applied && fault.kind === 'restart') {
          bootServer(fault.node);
        }
        return true;
      }
      default:
        return unreachable(occurrence);
    }
  }

  for (let server = 0; server < SERVERS; server += 1) {
    bootServer(nodeId(server));
  }
  for (let client = SERVERS; client < SERVERS + CLIENTS; client += 1) {
    const id = nodeId(client);
    settleClient(id, startClient(id, SERVERS));
  }

  return {
    now: () => sim.now(),
    events: () => sim.events(),
    finished: () => sim.finished(),
    ending() {
      if (!sim.finished()) {
        return undefined;
      }
      return sim.events() >= MAX_EVENTS ? 'events' : 'time';
    },
    step: stepOnce,
    runUntil(time) {
      // Each turn but the last is an event, and a run has MAX_EVENTS of them.
      for (let turn = 0; turn <= MAX_EVENTS; turn += 1) {
        if (!stepOnce() || sim.now() >= time) {
          return;
        }
      }
    },
    inject(fault) {
      if (recorded.length >= outsideMost) {
        return { ok: false, reason: 'too many faults' };
      }
      const own = copied(fault);
      const injected = sim.inject(own);
      if (injected.ok) {
        // After every recorded fault whose time is not later: the order the kernel runs them in.
        // At most MAX_INTERVENTIONS turns.
        let place = recorded.length;
        while (place > 0 && (recorded[place - 1]?.at ?? 0) > injected.at) {
          place -= 1;
        }
        recorded.splice(place, 0, { at: injected.at, fault: own });
      }
      return injected;
    },
    description: () => ({
      engineVersion: ENGINE_VERSION,
      plantedBug,
      chaos: { ...chaos },
      seed,
      interventions: recorded.slice(),
    }),
    trace: () => trace.events(),
    operations: () => history.operations(),
    cluster() {
      const view: ServerNow[] = [];
      for (let node = 0; node < SERVERS; node += 1) {
        const id = nodeId(node);
        const server = servers[node];
        if (server === null || server === undefined) {
          const saved = sim.read(id);
          view.push({
            node: id,
            state: 'crashed',
            term: saved.term,
            logLength: lastIndex(saved.log),
            commitIndex: index(0),
            clock: sim.clock(id),
          });
        } else {
          view.push({
            node: id,
            state: server.role,
            term: server.term,
            logLength: lastIndex(server.log),
            commitIndex: server.commitIndex,
            clock: sim.clock(id),
          });
        }
      }
      return view;
    },
    verdict() {
      const length = history.events().length;
      const over = sim.finished();
      if (answered?.length !== length || answered.over !== over) {
        const operations = history.operations();
        // The same answers are checked once; their explanation may say more once the run is over.
        const linearizable =
          answered?.length === length ? answered.linearizable : checkLinearizable(operations);
        answered = {
          length,
          over,
          linearizable,
          explanation:
            linearizable.kind === 'violation'
              ? explain(operations, linearizable.blocked, SERVERS, over)
              : null,
        };
      }
      const { linearizable, explanation } = answered;
      return { violations: invariants.violations().slice(), linearizable, explanation };
    },
    violations: () => invariants.violations().slice(),
    fingerprint: () => sim.fingerprint(),
    snapshot: () => ({
      sim: sim.snapshot(),
      servers: servers.slice(),
      clients: clients.slice(),
      trace: trace.snapshot(),
      history: history.snapshot(),
      invariants: invariants.snapshot(),
      recorded: recorded.slice(),
      nextPacket,
    }),
    restore(snapshot) {
      sim.restore(snapshot.sim);
      servers = snapshot.servers.slice();
      clients = snapshot.clients.slice();
      trace.restore(snapshot.trace);
      history.restore(snapshot.history);
      invariants.restore(snapshot.invariants);
      recorded = snapshot.recorded.slice();
      nextPacket = snapshot.nextPacket;
      answered = null;
    },
  };
}
