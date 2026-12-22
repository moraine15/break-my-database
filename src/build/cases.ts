import { readFileSync } from 'node:fs';
import { checkLinearizable } from '../engine/check/linearizable.ts';
import { REQUEST_TIMEOUT } from '../engine/clients/client.ts';
import type { Operation } from '../engine/clients/history.ts';
import type { Fault } from '../engine/kernel/faults.ts';
import { micros } from '../engine/kernel/units.ts';
import type { Micros, NodeId } from '../engine/kernel/units.ts';
import type { PlantedBug } from '../engine/raft/bugs.ts';
import type { Message } from '../engine/raft/messages.ts';
import { LEASE, MAX_BATCH, PROMISE } from '../engine/raft/step.ts';
import { encodeRunLink } from '../engine/record/link.ts';
import type { RunLink } from '../engine/record/link.ts';
import { seconds, seedText } from '../engine/record/print.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import { createRun, SERVERS } from '../engine/run.ts';
import type { ClusterView, Verdict } from '../engine/run.ts';
import { failureIn } from '../engine/search/hunt.ts';
import type { Failure } from '../engine/search/hunt.ts';
import { KNOWN_RUNS } from '../engine/search/known.ts';
import type { KnownFailure, KnownRun } from '../engine/search/known.ts';
import { CASE_ORDER, cases, SEEDS_WITHOUT_A_FAILURE, SHOWS_EARLIER } from '../content/cases.ts';
import type { Case, Excerpt } from '../content/cases.ts';
import { verdictSaid } from '../lab/tables.ts';
import { createPictureModel } from '../picture/model.ts';
import type { Picture } from '../picture/model.ts';
import { site } from '../site.config.ts';

// What the build works out for the eight case pages: each bug's known run is replayed to its end,
// held to failing as it is known to, and read for its picture, its link and every value in its
// words. A page tells what a run did, so each value below comes with the checks that the run still
// did it: when one fails, the build stops with the case's name, and the words must be read again.

/** The code of one excerpt, as the page shows it. */
export interface CodeCut {
  readonly file: string;
  /** Counted from 1, both included. */
  readonly from: number;
  readonly to: number;
  /** These lines on GitHub. */
  readonly href: string;
  readonly lines: readonly {
    readonly text: string;
    /** The bug changes what this line does. */
    readonly changed: boolean;
  }[];
}

export interface Drawn {
  readonly title: string;
  readonly from: Micros;
  readonly to: Micros;
  readonly picture: Picture;
}

export interface CasePage {
  readonly bug: PlantedBug;
  /** The case as src/content/cases.ts has it, every {{value}} filled in. */
  readonly told: Case;
  /** The run's own verdict, in the Lab's sentence. */
  readonly said: string;
  readonly detail: Drawn;
  /** The longer stretch of the run around the detail, if the case asks for one. */
  readonly strip: Drawn | null;
  /**
   * The known run, stopped as long before the mistake first shows as the picture starts before the
   * failure it tells: at the picture's own first event, unless the mistake shows earlier too.
   */
  readonly link: RunLink;
  /** A sentence that says when, if the mistake shows before the picture: the Lab opens there. */
  readonly earlier: string | null;
  /** The Lab's address with that run in it. */
  readonly href: string;
  readonly code: readonly CodeCut[];
  /** Where the rest of the mistake is, on GitHub, if the excerpts are not all of it. */
  readonly rest: { readonly text: string; readonly href: string } | null;
  readonly failure: Failure;
  /** Of the whole run, at its end. */
  readonly fingerprint: number;
}

type Values = Readonly<Record<string, string>>;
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
const inMicros = (time: number): Micros => micros(Math.round(time * SECOND));

/** Stops the build, with the case's name and what its page says that is no longer so. */
function stop(bug: PlantedBug, why: string): never {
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
function moment(time: number, digits = 2): string {
  const part = SECOND / 10 ** digits;
  return (Math.floor(time / part) / 10 ** digits).toFixed(digits);
}
/** What a write puts where, held on one line: "z = 966". */
const setting = ({ op }: Operation): string =>
  op.kind === 'write' ? `${op.key}\u00a0=\u00a0${String(op.value)}` : '';
/** A length of time in seconds, rounded. */
const lasting = (time: number, digits = 2): string => (time / SECOND).toFixed(digits);
const inMilliseconds = (time: number, digits = 0): string => (time / MILLISECOND).toFixed(digits);

/** The questions the cases ask of a run. Each stops the build where the run has no answer. */
function questions(run: Replayed) {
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
    const detail = failure.kind === 'rule' ? failure.detail : '';
    return Number(must(/position (\d+)/.exec(detail)?.[1], 'position in what its rule says'));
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
    const said = failure.kind === 'not-linearizable' ? failure.sentence : '';
    return must(form.exec(said), `verdict of the form its page tells: "${said}"`);
  }
  /** A read of an old value: the write it missed, and the read, as the checker names them. */
  function staleRead(): { write: Heard; read: Heard; seen: string } {
    const [, by, seen = '', at, writer, acked] = sentence(
      /^(c\d) read \w = (\d+) at ([\d.]+) s, after (c\d)'s write of \w = \d+ had been acknowledged at ([\d.]+) s\.$/,
    );
    return { write: answered(writer, acked), read: answered(by, at), seen };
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
    everyAnswerExplained,
  };
}

/** The values each case's sentences ask for, read from its run. */
const VALUES: Readonly<Record<PlantedBug, (run: ReturnType<typeof questions>) => Values>> = {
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
      (run.atFailure ?? []).every(
        ({ node, logLength }) => node === old || logLength > lastLogIndex,
      ),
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
    const batch = copied[0]?.message.entries.length ?? 0;
    run.hold(
      confirmed.length === 2 &&
        copied.every(
          ({ message: { entries } }) =>
            entries.length === batch &&
            entries.every(({ term, command }) => term === oldTerm && command.kind === 'request'),
        ),
      'two servers take the same requests of the old term, and nothing newer',
    );
    run.everyAnswerExplained();
    return {
      old: name(old),
      cut: moment(cut.at),
      'old.term': String(oldTerm),
      batch: String(batch),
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
    const [before, won] = run
      .leaders()
      .filter(({ at }) => at <= run.failure.at)
      .slice(-2);
    run.hold(
      before?.node === old && resume === run.failure.at,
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
    const [first, second] = run.verdict.violations;
    run.hold(
      second?.invariant === 'log-matching' && second.at === first?.at,
      '“log matching” breaks in the same instant',
    );
    run.hold(run.known.description.chaos.messages, 'the network still loses messages');
    run.everyAnswerExplained();
    return {
      old: name(old),
      'old.term': String(before?.term),
      pause: moment(pause.at),
      new: name(run.must(won, 'later leader').node),
      term: String(won?.term),
      leads: moment(run.must(won, 'later leader').at),
      resume: moment(resume),
      own: String(taken.length),
      lost: String(run.position()),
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
    run.hold(
      run
        .messages('delivered', 'result')
        .some(
          ({ from, to, at }) =>
            from === won.node && to === write.client && at === write.completedAt,
        ),
      'the write went through the new leader',
    );
    run.hold(
      read.invokedAt > write.completedAt &&
        run
          .messages('delivered', 'result')
          .some(
            ({ from, to, at }) =>
              from === led.node && to === read.client && at === read.completedAt,
          ),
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
      write: setting(write),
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
    run.hold(
      run
        .messages('delivered', 'result')
        .some(({ from, to, at }) => from === old && to === read.client && at === read.completedAt),
      'the old leader answered the read',
    );
    return {
      fault: moment(cut.at),
      old: name(old),
      lease: inMilliseconds(LEASE),
      promise: inMilliseconds(PROMISE),
      stretched: `${inMilliseconds((LEASE * 1_000_000) / slowed.fault.partsPerMillion)}\u00a0ms`,
      new: name(won.node),
      leads: moment(won.at),
      writer: name(write.client),
      write: setting(write),
      acked: moment(write.completedAt),
      reader: name(read.client),
      seen,
      heard: moment(read.completedAt),
    };
  },

  'apply-twice'(run) {
    const pause = run.fault(0, 'pause');
    const [, by, told, from = '', to = '', readBy, heard] = run.sentence(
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
      'from.value': from,
      'to.value': to,
      timeout: inMilliseconds(REQUEST_TIMEOUT),
      told: moment(change.completedAt),
      reader: name(read.client),
      heard: moment(read.completedAt),
      paused: lasting(pause.fault.forMicros),
      before: lasting(run.failure.at - pause.at, 0),
    };
  },
};

/** The case with every {{value}} of its sentences filled in: none may be missing, or left over. */
function fill(bug: PlantedBug, told: Case, own: Values, shared: Values): Case {
  const used = new Set<string>();
  const filled = (sentence: string): string =>
    sentence.replaceAll(/\{\{([\w.]+)\}\}/g, (_, value: string) => {
      used.add(value);
      return own[value] ?? shared[value] ?? stop(bug, `there is no value for {{${value}}}`);
    });
  const page: Case = {
    ...told,
    consequence: filled(told.consequence),
    caption: filled(told.caption),
    catches: filled(told.catches),
    found: filled(told.found),
  };
  const idle = Object.keys(own).filter((value) => !used.has(value));
  if (idle.length > 0) {
    stop(bug, `no sentence of its page uses the value ${idle.join(', ')}`);
  }
  return page;
}

/** One excerpt of a source file, its lines as they stand there, those the bug changes marked. */
export function cutCode(bug: PlantedBug, source: string, excerpt: Excerpt): CodeCut {
  const { file, first, last, changed = [] } = excerpt;
  const lines = source.split('\n');
  /** Where these lines start between two places of the file, which must be one place. */
  const find = (text: string, from: number, to: number): number => {
    const wanted = text.split('\n').map((line) => line.trim());
    const places: number[] = [];
    for (let place = from; place + wanted.length <= to; place += 1) {
      if (wanted.every((line, offset) => lines[place + offset]?.trim() === line))
        places.push(place);
    }
    const [only] = places;
    if (only === undefined || places.length > 1) {
      return stop(
        bug,
        `${file} has ${only === undefined ? 'no line' : `${String(places.length)} lines`} "${text}"`,
      );
    }
    return only;
  };
  const start = find(first, 0, lines.length);
  const end = find(last, start, lines.length) + last.split('\n').length;
  const marked = new Set(changed.map((text) => find(text, start, end)));
  const cut = lines.slice(start, end).map((text, offset) => ({
    text,
    // In code the name stands in single quotes; in a comment, in double ones.
    changed: marked.has(start + offset) || text.includes(`'${bug}'`),
  }));
  if (!cut.some((line) => line.changed)) {
    stop(bug, `no line of its excerpt from ${file} is the bug's`);
  }
  return {
    file,
    from: start + 1,
    to: end,
    href: `${onGitHub(file)}#L${String(start + 1)}-L${String(end)}`,
    lines: cut,
  };
}

const onGitHub = (file: string): string => `${site.repository}/blob/main/${file}`;

/** How it failed, as known.ts writes it down. */
const written = (failure: Failure): KnownFailure =>
  failure.kind === 'rule'
    ? { kind: 'rule', invariant: failure.invariant }
    : { kind: 'not-linearizable', shape: failure.shape };
const inWords = (failure: KnownFailure): string =>
  failure.kind === 'rule' ? `the rule ${failure.invariant}` : `the checker, ${failure.shape}`;

/** The moment from which on no order explains the answers given so far, in a run that ends so. */
function firstUnexplained(operations: readonly Operation[]): Micros {
  const answers = operations
    .flatMap(({ completedAt }) => (completedAt === null ? [] : [completedAt]))
    .sort((a, b) => a - b);
  /** The operations as they stood at a time: those asked by then, answered if they were by then. */
  const until = (time: Micros): Operation[] =>
    operations
      .filter(({ invokedAt }) => invokedAt <= time)
      .map((operation) =>
        operation.completedAt !== null && operation.completedAt <= time
          ? operation
          : { ...operation, completedAt: null, result: null },
      );
  // What no order explains, no later answer mends, so the first such moment is found by halves:
  // a dozen turns.
  let low = 0;
  let high = answers.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const time = answers[middle];
    if (time !== undefined && checkLinearizable(until(time)).kind === 'violation') {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return answers[low] ?? micros(0);
}

/**
 * One case, from its known run. A run that does not fail, or fails in another way than it is known
 * to, stops the build: the page would show a clean run as a failing one, or tell another story.
 */
export function casePage(bug: PlantedBug, known: KnownRun = KNOWN_RUNS[bug]): CasePage {
  const told = cases[bug];
  const { description } = known;
  const from = inMicros(told.window.from);
  const to = inMicros(told.window.to);

  const run = createRun(description);
  run.runUntil(from);
  let link: RunLink = { description, events: run.events(), fingerprint: run.fingerprint() };
  let atFailure: ClusterView | null = null;
  // Ends by itself: 120 simulated seconds or 60,000 events.
  while (run.step()) {
    if (atFailure === null && run.violations().length > 0) {
      atFailure = run.cluster();
    }
  }

  const failure = failureIn(run) ?? stop(bug, 'its known run does not fail');
  const now = written(failure);
  const { fails, found } = known;
  const asKnown =
    now.kind === 'rule'
      ? fails.kind === 'rule' && fails.invariant === now.invariant
      : fails.kind === 'not-linearizable' && fails.shape === now.shape;
  if (!asKnown) {
    stop(bug, `its known run fails by ${inWords(now)}, not by ${inWords(fails)}`);
  }
  if (told.caughtBy !== (now.kind === 'rule' ? now.invariant : 'checker')) {
    stop(bug, `its page says it is caught by ${told.caughtBy}, not by ${inWords(now)}`);
  }
  if (failure.at < from || failure.at > to) {
    stop(bug, `it fails at ${seconds(failure.at)} s, outside its picture`);
  }

  // A broken rule is seen as it breaks. The checker names one answer it cannot explain, and the
  // run may have given others before it: the Lab would then open on a run that has failed already.
  const first = failure.kind === 'rule' ? failure.at : firstUnexplained(run.operations());
  if (first < from) {
    const sooner = createRun(description, { trace: false });
    sooner.runUntil(micros(first - (failure.at - from)));
    link = { description, events: sooner.events(), fingerprint: sooner.fingerprint() };
  }

  const trace = run.trace();
  const verdict = run.verdict();
  const own = VALUES[bug](
    questions({
      bug,
      known,
      trace,
      verdict,
      operations: run.operations(),
      failure,
      atFailure,
    }),
  );
  const faults = description.interventions.length;
  const shared: Values = {
    'found.seeds': found.by === 'hunt' ? String(found.seedsTried) : '',
    faults: `${String(faults)} ${faults === 1 ? 'fault' : 'faults'}`,
    'hunt.limit': SEEDS_WITHOUT_A_FAILURE.toLocaleString('en'),
  };
  if (told.found.includes('aimed by hand') !== (found.by === 'directed')) {
    stop(bug, 'its page says that its run was found in another way than it was');
  }

  const model = createPictureModel(SERVERS);
  model.add(trace);
  const drawn = (start: Micros, end: Micros): Drawn => {
    // Two decimals, or three where the window is finer than that.
    const digits = [start, end].every((time) => time % 10_000 === 0) ? 2 : 3;
    return {
      title: `The trace of run ${seedText(description.seed)}, from ${moment(start, digits)}\u00a0s to ${moment(end, digits)}\u00a0s`,
      from: start,
      to: end,
      picture: model.window(start, end, false),
    };
  };

  return {
    bug,
    told: fill(bug, told, own, shared),
    said: verdictSaid(verdict).said ?? stop(bug, 'its verdict says nothing'),
    detail: drawn(from, to),
    strip:
      told.strip === undefined ? null : drawn(inMicros(told.strip.from), inMicros(told.strip.to)),
    link,
    earlier: first < from ? SHOWS_EARLIER.replace('{{first}}', moment(first)) : null,
    href: `/lab#r=${encodeRunLink(link)}`,
    code: told.code.map((excerpt) => cutCode(bug, readFileSync(excerpt.file, 'utf8'), excerpt)),
    rest: told.rest === undefined ? null : { text: told.rest.text, href: onGitHub(told.rest.file) },
    failure,
    fingerprint: run.fingerprint(),
  };
}

let remembered: readonly CasePage[] | undefined;

/** All eight in their order, computed once in a build or a test file and then remembered. */
export function casePages(): readonly CasePage[] {
  remembered ??= CASE_ORDER.map((bug) => casePage(bug));
  return remembered;
}
