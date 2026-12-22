import { REQUEST_TIMEOUT } from '../engine/clients/client.ts';
import type { Operation } from '../engine/clients/history.ts';
import type { Fault } from '../engine/kernel/faults.ts';
import type { Micros, NodeId } from '../engine/kernel/units.ts';
import type { PlantedBug } from '../engine/raft/bugs.ts';
import type { Message } from '../engine/raft/messages.ts';
import { LEASE, MAX_BATCH, PROMISE } from '../engine/raft/step.ts';
import { seconds } from '../engine/record/print.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import { SERVERS } from '../engine/run.ts';
import type { ClusterView, Verdict } from '../engine/run.ts';
import type { Failure } from '../engine/search/hunt.ts';
import type { KnownRun } from '../engine/search/known.ts';

// The questions the eight cases ask of their runs, and the values their sentences take from the
// answers. A page tells what a run did, so each value comes with the checks that the run still did
// it: when one fails, the build stops with the case's name, and the words must be read again.

export type Values = Readonly<Record<string, string>>;
type Of<Kind extends TraceEvent['kind']> = Extract<TraceEvent, { kind: Kind }>;
/** An operation that was answered. */
type Heard = Operation & { readonly completedAt: Micros };

/** A known run at its end, with what a case reads of it. */
interface Replayed {
  readonly bug: PlantedBug;
  readonly known: KnownRun;
  readonly trace: readonly TraceEvent[];
  readonly verdict: Verdict;
  readonly operations: readonly Operation[];
  readonly failure: Failure;
  /** The cluster right after the event that broke the first rule; null if none broke. */
  readonly atFailure: ClusterView | null;
}

const SECOND = 1_000_000;
const MILLISECOND = 1_000;

/** Stops the build, with the case's name and what its page says that is no longer so. */
export function stop(bug: PlantedBug, why: string): never {
  throw new Error(`the case "${bug}": ${why}`);
}

/** A server is n1, n2, ...; a client, whose id comes after the servers', is c1, c2, .... */
const name = (node: NodeId): string =>
  node < SERVERS ? `n${String(node + 1)}` : `c${String(node - SERVERS + 1)}`;

/**
 * A moment of the run, to the last hundredth of a second that has passed (or a finer part): cut
 * and not rounded, because the verdict's own sentence and the Lab's clock are, and all three stand
 * beside each other. 13176778 is "13.17".
 */
export function moment(time: number, digits = 2): string {
  const part = SECOND / 10 ** digits;
  return (Math.floor(time / part) / 10 ** digits).toFixed(digits);
}
/** A length of time in seconds, rounded. */
const lasting = (time: number, digits = 2): string => (time / SECOND).toFixed(digits);
const inMilliseconds = (time: number, digits = 0): string => (time / MILLISECOND).toFixed(digits);

/** The questions the cases ask of a run. Each stops the build where the run has no answer. */
export function questions(run: Replayed) {
  const { bug, known, trace, operations, failure, verdict } = run;
  const { interventions } = known.description;

  function must<T>(found: T | null | undefined, what: string): T {
    return found ?? stop(bug, `its run has no ${what}`);
  }
  /** What a sentence of the page says of the run, held to be so. */
  function hold(so: boolean, what: string): void {
    if (!so) stop(bug, `its page says that ${what}, and in its run that is not so`);
  }
  /** The fault at this place of the description, which must be of this kind. */
  function fault<Kind extends Fault['kind']>(place: number, kind: Kind) {
    const found = interventions[place];
    if (found?.fault.kind !== kind) {
      return stop(bug, `fault ${String(place + 1)} of its run is not "${kind}"`);
    }
    return { at: found.at, fault: found.fault as Extract<Fault, { kind: Kind }> };
  }
  /** Every election won, in order. */
  function leaders(): Of<'role'>[] {
    return trace.filter(
      (event): event is Of<'role'> => event.kind === 'role' && event.role === 'leader',
    );
  }
  /** The server elected by the very event the failure is seen at. */
  function leaderAtFailure(): Of<'role'> {
    return must(
      leaders().find((event) => event.at === failure.at),
      'election at the moment it fails',
    );
  }
  /** The messages of one kind that were sent, delivered or dropped, in order. */
  function messages<Kind extends Message['kind']>(
    happened: 'sent' | 'delivered' | 'dropped',
    kind: Kind,
  ) {
    return trace.flatMap((event) =>
      event.kind === happened && event.message.kind === kind
        ? [{ ...event, message: event.message as Extract<Message, { kind: Kind }> }]
        : [],
    );
  }
  /** The position in the log that the broken rule's own sentence names. */
  function position(): number {
    const found = failure.kind === 'rule' ? /position (\d+)/.exec(failure.detail)?.[1] : null;
    return Number(must(found, 'position in what its rule says'));
  }
  /** What a write put where, held on one line: "z = 966". */
  function setting({ op }: Operation): string {
    return op.kind === 'write'
      ? `${op.key}\u00a0=\u00a0${String(op.value)}`
      : stop(bug, 'the operation its page calls a write is none');
  }
  /** The write acknowledged at a position of the log before the failure. */
  function acknowledgedAt(at: number): { writer: string; write: string; acked: string } {
    // The first entry sent for the position is the acknowledged one: what stands there later came
    // from another leader.
    const { command } = must(
      messages('sent', 'append-entries')
        .map(({ message }) => message.entries[at - message.prevLogIndex - 1])
        .find((entry) => entry !== undefined),
      `entry at position ${String(at)}`,
    );
    const write = must(
      operations.find(
        ({ client, number, op }) =>
          command.kind === 'request' &&
          op.kind === 'write' &&
          client === command.client &&
          number === command.number,
      ),
      `write at position ${String(at)}`,
    );
    const heard = must(write.completedAt, `answer to the write at position ${String(at)}`);
    hold(heard <= failure.at, 'the write was acknowledged before the run failed');
    return { writer: name(write.client), write: setting(write), acked: moment(heard) };
  }
  /** The operation that the checker's sentence names by its client and the time of its answer. */
  function answered(client: string | undefined, time: string | undefined): Heard {
    for (const operation of operations) {
      const { completedAt } = operation;
      if (
        completedAt !== null &&
        name(operation.client) === client &&
        seconds(completedAt) === time
      )
        return { ...operation, completedAt };
    }
    return stop(bug, 'its run has no operation that its verdict names');
  }
  /** What the checker's sentence says, taken apart. */
  function sentence(form: RegExp): RegExpExecArray {
    const found = failure.kind === 'rule' ? null : form.exec(failure.sentence);
    return must(found, 'verdict of the form its page tells');
  }
  /** A read of an old value: the write it missed, and the read, as the checker names them. */
  function staleRead(): { write: Heard; read: Heard; seen: string } {
    const [, by, seen, at, writer, acked] = sentence(
      /^(c\d) read \w = (\d+) at ([\d.]+) s, after (c\d)'s write of \w = \d+ had been acknowledged at ([\d.]+) s\.$/,
    );
    return {
      write: answered(writer, acked),
      read: answered(by, at),
      seen: must(seen, 'value in its verdict'),
    };
  }
  /** Whether the client heard this answer from this server. */
  function heardFrom(server: NodeId, { client, completedAt }: Heard): boolean {
    return messages('delivered', 'result').some(
      ({ from, to, at }) => from === server && to === client && at === completedAt,
    );
  }
  function everyAnswerExplained(): void {
    hold(verdict.linearizable.kind === 'linearizable', 'the checker explains every answer');
  }

  return {
    ...run,
    must,
    hold,
    fault,
    leaders,
    leaderAtFailure,
    messages,
    position,
    acknowledgedAt,
    sentence,
    answered,
    staleRead,
    heardFrom,
    setting,
    everyAnswerExplained,
  };
}

/** The values each case's sentences ask for, read from its run. */
export const VALUES: Readonly<Record<PlantedBug, (run: ReturnType<typeof questions>) => Values>> = {
  'vote-for-anyone'(run) {
    const cut = run.fault(0, 'partition');
    const heal = run.fault(1, 'heal-all');
    const [old] = cut.fault.side;
    const won = run.leaderAtFailure();
    run.hold(cut.fault.side.length === 1 && won.node === old, 'the server cut off is elected');
    const { lastLogIndex } = run.must(
      run.messages('sent', 'request-vote').findLast(({ from, at }) => from === old && at <= won.at),
      'request for votes by the server cut off',
    ).message;
    const voters = run
      .messages('delivered', 'vote')
      .filter(({ to, message }) => to === old && message.granted && message.term === won.term)
      .map(({ from }) => from);
    run.hold(new Set(voters).size === SERVERS - 1, 'each of the other four votes for it');
    run.hold(
      run
        .must(run.atFailure, 'cluster at the moment it fails')
        .every(({ node, logLength }) => node === old || logLength > lastLogIndex),
      'the logs of the other four are longer',
    );
    const { violations, linearizable } = run.verdict;
    run.hold(violations.length === 3, 'two more rules break after the first');
    run.hold(linearizable.kind === 'violation', 'the checker also finds an answer');
    const last = run.must(violations.at(-1), 'last broken rule');
    const lost = run.position();
    return {
      old: name(won.node),
      cut: moment(cut.at),
      'old.log': String(lastLogIndex),
      heal: moment(heal.at),
      leads: moment(won.at),
      term: String(won.term),
      lost: String(lost),
      ...run.acknowledgedAt(lost),
      after: inMilliseconds(last.at - run.failure.at),
    };
  },

  'count-old-terms'(run) {
    const cut = run.fault(0, 'isolate');
    const heal = run.fault(8, 'heal-all');
    const again = run.fault(9, 'isolate');
    const old = cut.fault.node;
    const won = run.leaderAtFailure();
    const back = run.must(
      run.leaders().find(({ node, at }) => node === old && at > heal.at && at < again.at),
      'second election of the server cut off',
    );
    run.hold(again.fault.node === old, 'the same server is cut off again');
    const lastTerm = (node: NodeId): number =>
      run.must(
        run
          .messages('sent', 'request-vote')
          .findLast(({ from, at }) => from === node && at <= won.at),
        `request for votes by ${name(node)}`,
      ).message.lastLogTerm;
    const oldTerm = lastTerm(old);
    // Who confirmed the old entries to the old leader, and what it had sent them.
    const confirmed = run
      .messages('delivered', 'append-result')
      .filter(
        ({ to, at, message }) => to === old && at > back.at && at < again.at && message.success,
      );
    const copied = confirmed.map(({ from, message }) =>
      run.must(
        run
          .messages('delivered', 'append-entries')
          .find(
            ({ to, at, message: sent }) =>
              to === from &&
              at > back.at &&
              sent.term === back.term &&
              sent.prevLogIndex + sent.entries.length === message.index,
          ),
        `entries that ${name(from)} confirmed`,
      ),
    );
    const [first, second] = [...confirmed].sort((a, b) => a.from - b.from);
    const { entries: batch } = run.must(copied[0], 'entries that a server confirmed').message;
    run.hold(
      confirmed.length === 2 &&
        copied.every(
          ({ message: { entries } }) =>
            entries.length === batch.length &&
            entries.every(({ term, command }) => term === oldTerm && command.kind === 'request'),
        ),
      'two servers take the same entries of the old term, and nothing newer',
    );
    run.hold(
      batch.every(({ command }) => {
        const asked = run.operations.find(
          ({ client, number }) =>
            command.kind === 'request' && client === command.client && number === command.number,
        );
        const heard = asked?.completedAt ?? null;
        return heard === null || heard > run.failure.at;
      }),
      'no client had been told that these entries succeeded',
    );
    run.everyAnswerExplained();
    return {
      old: name(old),
      cut: moment(cut.at),
      'old.term': String(oldTerm),
      batch: String(batch.length),
      r1: name(run.must(first, 'first copy').from),
      r2: name(run.must(second, 'second copy').from),
      commits: moment(run.must(confirmed[1], 'third copy').at),
      new: name(won.node),
      'new.last': String(lastTerm(won.node)),
      term: String(won.term),
      leads: moment(won.at),
      'batch.max': String(MAX_BATCH),
      away: lasting(heal.at - cut.at),
    };
  },

  'forget-the-vote'(run) {
    const crash = run.fault(0, 'crash');
    const restart = run.fault(1, 'restart');
    const voter = crash.fault.node;
    const second = run.leaderAtFailure();
    const first = run.must(run.leaders()[0], 'first leader');
    const [vote, voteAgain] = run
      .messages('sent', 'vote')
      .filter(
        ({ from, message }) => from === voter && message.granted && message.term === first.term,
      );
    run.hold(
      first.node !== second.node && first.term === second.term && restart.fault.node === voter,
      'two servers lead one term',
    );
    run.hold(
      vote?.to === first.node && vote.at + 1 === crash.at,
      'the voter crashes a microsecond after its first vote',
    );
    run.hold(
      voteAgain?.to === second.node && voteAgain.at >= restart.at,
      'it votes for the other after its restart',
    );
    run.everyAnswerExplained();
    return {
      a: name(first.node),
      b: name(second.node),
      term: String(first.term),
      voter: name(voter),
      vote1: moment(run.must(vote, 'first vote').at, 4),
      down: inMilliseconds(restart.at - crash.at, 1),
      leads1: moment(first.at, 4),
      leads2: moment(second.at, 4),
    };
  },

  'answer-before-saving'(run) {
    const crashes = [run.fault(0, 'crash'), run.fault(1, 'crash'), run.fault(2, 'crash')] as const;
    const [one, two, three] = crashes;
    const [leader, ...others] = run.leaders();
    run.hold(others.length === 0, 'one server leads from its election to the end');
    run.hold(three.at === run.failure.at, 'the rule breaks at the third crash');
    const lost = run.position();
    const servers = run.must(run.atFailure, 'cluster at the moment it fails');
    run.hold(
      crashes.every(({ fault: { node } }) => servers[node]?.logLength === 0),
      'each server that crashes loses its whole log',
    );
    const left = servers.filter(({ logLength }) => logLength >= lost).map(({ node }) => name(node));
    run.hold(left.length === 2, 'two servers still hold the write');
    run.everyAnswerExplained();
    return {
      leader: name(run.must(leader, 'leader').node),
      leads: moment(run.must(leader, 'leader').at),
      d1: name(one.fault.node),
      t1: moment(one.at),
      d2: name(two.fault.node),
      t2: moment(two.at),
      d3: name(three.fault.node),
      t3: moment(three.at),
      ...run.acknowledgedAt(lost),
      left: left.join(' and '),
    };
  },

  'keep-the-wrong-tail'(run) {
    const pause = run.fault(2, 'pause');
    const old = pause.fault.node;
    const resume = pause.at + pause.fault.forMicros;
    const led = run.leaders().filter(({ at }) => at <= run.failure.at);
    const before = run.must(led.at(-2), 'leader before the pause');
    const won = run.must(led.at(-1), 'leader during the pause');
    run.hold(
      before.node === old && resume === run.failure.at,
      'the paused leader fails as it resumes',
    );
    // Everything held for it during the pause arrives in one instant: first requests, which it
    // takes as a leader, then the news that it is none.
    const follows = run.trace.findIndex(
      (event) =>
        event.kind === 'role' &&
        event.node === old &&
        event.role === 'follower' &&
        event.at === resume,
    );
    const taken = run.trace
      .slice(0, Math.max(follows, 0))
      .filter(
        (event) =>
          event.kind === 'delivered' &&
          event.to === old &&
          event.at === resume &&
          event.message.kind === 'request',
      );
    const lost = run.position();
    run.hold(
      run
        .messages('delivered', 'append-entries')
        .some(
          ({ from, to, at, message: { prevLogIndex, entries } }) =>
            from === won.node &&
            to === old &&
            at === resume &&
            prevLogIndex < lost &&
            lost <= prevLogIndex + entries.length,
        ),
      'the new leader’s entry for that position arrives in the same instant',
    );
    const [first, second] = run.verdict.violations;
    run.hold(
      second?.invariant === 'log-matching' && second.at === first?.at,
      '“log matching” breaks in the same instant',
    );
    run.hold(run.known.description.chaos.messages, 'the network still loses messages');
    run.everyAnswerExplained();
    return {
      old: name(old),
      'old.term': String(before.term),
      pause: moment(pause.at),
      new: name(won.node),
      term: String(won.term),
      leads: moment(won.at),
      resume: moment(resume),
      own: String(taken.length),
      lost: String(lost),
    };
  },

  'read-from-memory'(run) {
    const cut = run.fault(0, 'partition');
    const led = run.must(
      run.leaders().findLast(({ at }) => at < cut.at),
      'leader before the cut',
    );
    const others = cut.fault.side.filter((node) => node !== led.node);
    const [other] = others;
    run.hold(
      cut.fault.side.includes(led.node) && others.length === 1,
      'the leader is cut off with one other server',
    );
    const won = run.must(run.leaders().at(-1), 'leader after the cut');
    run.hold(won.at > cut.at && !cut.fault.side.includes(won.node), 'the others elect a leader');
    const { write, read, seen } = run.staleRead();
    run.hold(run.heardFrom(won.node, write), 'the write went through the new leader');
    run.hold(
      read.invokedAt > write.completedAt && run.heardFrom(led.node, read),
      'the old leader answered a read asked after the write',
    );
    run.hold(run.known.description.chaos.messages, 'the network still loses messages');
    return {
      old: name(led.node),
      with: name(run.must(other, 'other server cut off')),
      cut: moment(cut.at),
      new: name(won.node),
      leads: moment(won.at),
      writer: name(write.client),
      write: run.setting(write),
      acked: moment(write.completedAt),
      reader: name(read.client),
      seen,
    };
  },

  'trust-the-clock'(run) {
    const slowed = run.fault(0, 'clock-rate');
    const cut = run.fault(1, 'isolate');
    const old = slowed.fault.node;
    run.hold(cut.fault.node === old && cut.at === slowed.at, 'both faults meet one server at once');
    run.hold(
      slowed.fault.partsPerMillion === 250_000,
      'its clock drops to a quarter of true speed',
    );
    const won = run.must(run.leaders().at(-1), 'leader after the cut');
    const { write, read, seen } = run.staleRead();
    run.hold(
      won.at > cut.at && write.completedAt > won.at && read.invokedAt > write.completedAt,
      'the new leader takes the write before the read is asked',
    );
    run.hold(run.heardFrom(old, read), 'the old leader answered the read');
    return {
      fault: moment(cut.at),
      old: name(old),
      lease: inMilliseconds(LEASE),
      promise: inMilliseconds(PROMISE),
      stretched: `${inMilliseconds((LEASE * 1_000_000) / slowed.fault.partsPerMillion)}\u00a0ms`,
      new: name(won.node),
      leads: moment(won.at),
      writer: name(write.client),
      write: run.setting(write),
      acked: moment(write.completedAt),
      reader: name(read.client),
      seen,
      heard: moment(read.completedAt),
    };
  },

  'apply-twice'(run) {
    const pause = run.fault(0, 'pause');
    const [, by, told, from, to, readBy, heard] = run.sentence(
      /^(c\d) was told at ([\d.]+) s that its change of x from (\d+) to (\d+) did not happen, but (c\d) read x = \d+ at ([\d.]+) s\.$/,
    );
    const change = run.answered(by, told);
    const read = run.answered(readBy, heard);
    const asked = run.must(
      run
        .messages('delivered', 'request')
        .find((event) => event.from === change.client && event.message.number === change.number),
      'server that is asked for the change',
    );
    run.hold(
      run
        .messages('dropped', 'result')
        .some(
          (event) =>
            event.from === asked.to &&
            event.to === change.client &&
            event.message.number === change.number &&
            event.message.result.kind === 'cas' &&
            event.message.result.swapped,
        ),
      'the change was done and its answer lost',
    );
    run.hold(
      run
        .messages('sent', 'request')
        .some(
          (event) =>
            event.from === change.client &&
            event.message.number === change.number &&
            event.at === change.invokedAt + REQUEST_TIMEOUT,
        ),
      'the client asks again when it has waited',
    );
    run.hold(run.known.description.chaos.messages, 'the network still loses messages');
    return {
      client: name(change.client),
      leader: name(asked.to),
      asked: moment(change.invokedAt),
      'from.value': run.must(from, 'value the change was from'),
      'to.value': run.must(to, 'value the change was to'),
      timeout: inMilliseconds(REQUEST_TIMEOUT),
      told: moment(change.completedAt),
      reader: name(read.client),
      heard: moment(read.completedAt),
      paused: lasting(pause.fault.forMicros),
      before: lasting(run.failure.at - pause.at, 0),
    };
  },
};
