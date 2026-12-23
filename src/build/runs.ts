import { campaign } from '../content/campaign.ts';
import type { Campaign } from '../content/campaign.ts';
import { tests } from '../content/tests.ts';
import type { Linearizability } from '../engine/check/linearizable.ts';
import type { Operation } from '../engine/clients/history.ts';
import type { Micros } from '../engine/kernel/units.ts';
import { PLANTED_BUGS } from '../engine/raft/bugs.ts';
import { encodeRunLink } from '../engine/record/link.ts';
import type { RunLink } from '../engine/record/link.ts';
import { invariantWords, seedText } from '../engine/record/print.ts';
import type { TraceEvent } from '../engine/record/trace.ts';
import { CHAOS, createRun, ENGINE_VERSION } from '../engine/run.ts';
import type { RunDescription, Verdict } from '../engine/run.ts';
import { KNOWN_RUNS } from '../engine/search/known.ts';
import { capital, moment } from '../picture/words.ts';
import { name } from './case-values.ts';
import { casePages } from './cases.ts';
import { recordedRun, SEED } from './recorded-run.ts';
import type { RecordedRun } from './recorded-run.ts';

// What the home page prints under its first screen: the six runs of the slips, the recorded run as
// an itinerary, and the numbers. All of it comes from runs made in this build and from the two
// files that tools write; nothing is typed here.

/** Six seeds in a row, from the recorded run's own. */
const SLIPS = 6;

/** A time of the run as the page prints it: cut, as `moment` says, with its unit. */
const at = (time: Micros): string => `${moment(time)}\u00a0s`;
const answeredOf = (operations: readonly Operation[]): number =>
  operations.filter(({ result }) => result !== null).length;
/** The Lab's address with this run in it, at this event. */
const inTheLab = (link: RunLink): string => `/lab#r=${encodeRunLink(link)}`;

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
/** A small count in words, for a sentence: 8 is "eight". */
export function inWords(count: number): string {
  const words = WORDS[count];
  if (words === undefined) throw new Error(`no word for ${String(count)}`);
  return words;
}
/** The same at the start of a sentence: "Eight". */
export const atTheStart = (count: number): string => capital(inWords(count));

/** A count with what is counted: "1 fault", "2,000 faults". */
export function counted(count: number, one: string, more = `${one}s`): string {
  return `${count.toLocaleString('en')} ${count === 1 ? one : more}`;
}

/** One run of random faults, played to its end, as its slip prints it. */
export interface SlipRun {
  readonly seed: string;
  /**
   * When its schedule put in a fault, or a repair, in order: those the run applied, which are the
   * ones the Lab does not mark "not applied". A crash or a pause that finds its server down is not,
   * nor is a restart that finds it up.
   */
  readonly faults: readonly Micros[];
  readonly events: number;
  readonly endedAt: Micros;
  /** `endedAt` in seconds, as the Lab's clock shows it. */
  readonly length: string;
  readonly answered: number;
  readonly verdict: string;
  /** Opens the run in the Lab, at its last event. */
  readonly href: string;
}

/** A run's verdict in words: whether a rule was broken, or else whether the answers fit one order. */
export function verdictWords({
  violations: [first],
  linearizable,
}: Pick<Verdict, 'violations' | 'linearizable'>): string {
  if (first !== undefined) {
    return `Rule broken: ${invariantWords(first.invariant)}.`;
  }
  const words: Readonly<Record<Linearizability['kind'], string>> = {
    linearizable: 'No rule broken. Every answer is explained by one order.',
    violation: 'No rule broken, but no one order explains every answer.',
    undecided: 'No rule broken. Whether one order explains every answer was not decided.',
  };
  return words[linearizable.kind];
}

function slipRun(low: number): SlipRun {
  const description: RunDescription = {
    engineVersion: ENGINE_VERSION,
    plantedBug: null,
    chaos: CHAOS,
    seed: { high: SEED.high, low },
    interventions: [],
  };
  const run = createRun(description);
  // Ends by itself: 120 simulated seconds or 60,000 events.
  while (run.step());
  const events = run.events();
  return {
    seed: seedText(description.seed),
    faults: run
      .trace()
      .flatMap((event) => (event.kind === 'fault' && event.applied ? [event.at] : [])),
    events,
    endedAt: run.now(),
    length: at(run.now()),
    answered: answeredOf(run.operations()),
    verdict: verdictWords(run.verdict()),
    href: inTheLab({ description, events, fingerprint: run.fingerprint() }),
  };
}

export interface Row {
  readonly what: string;
  /** What stands at the row's right end: a time in seconds, or a count. */
  readonly value: string;
  /** When it happened; null for a count. */
  readonly at: Micros | null;
}

export interface Stage {
  readonly title: string;
  readonly rows: readonly Row[];
}

/** The recorded run, stage by stage. */
export interface Itinerary {
  readonly seed: string;
  readonly stages: readonly Stage[];
  readonly verdict: string;
  readonly length: string;
  readonly href: string;
}

type Of<Kind extends TraceEvent['kind']> = Extract<TraceEvent, { kind: Kind }>;

/** The election the new leader wins after the cut, or a build that stops. */
function newLeaderWins({ trace, cutAt, newLeader }: RecordedRun): Of<'role'> {
  const won = trace.find(
    (event): event is Of<'role'> =>
      event.kind === 'role' &&
      event.node === newLeader &&
      event.role === 'leader' &&
      event.at > cutAt,
  );
  if (won === undefined) throw new Error('the recorded run has no leader after the cut');
  return won;
}

function itineraryOf(run: RecordedRun): Itinerary {
  const { trace, cutAt, healedAt, stoppedAt, oldLeader, newLeader } = run;

  /** The first event of this kind that is so, or a build that stops. */
  function first<Kind extends TraceEvent['kind']>(
    kind: Kind,
    what: string,
    is: (event: Of<Kind>) => boolean,
  ): Of<Kind> {
    const found = trace.find(
      (event): event is Of<Kind> => event.kind === kind && is(event as Of<Kind>),
    );
    if (found === undefined) throw new Error(`the recorded run has no ${what}`);
    return found;
  }
  /** Whoever stood last before this election, which is the winner itself. */
  function standing(won: Of<'role'>): Of<'role'> {
    const stood = trace.findLast(
      (event): event is Of<'role'> =>
        event.kind === 'role' &&
        event.node === won.node &&
        event.role === 'candidate' &&
        event.at <= won.at,
    );
    if (stood?.term !== won.term) {
      throw new Error(`the recorded run has no candidate for term ${String(won.term)}`);
    }
    return stood;
  }

  const oldWon = first('role', 'first leader', ({ role }) => role === 'leader');
  if (oldWon.node !== oldLeader) throw new Error('the recorded run’s first leader is not cut off');
  const oldStood = standing(oldWon);
  const heard = first('completed', 'answer', () => true);
  const newWon = newLeaderWins(run);
  const newStood = standing(newWon);
  const heardAfter = first('completed', 'answer after the cut', ({ at: when }) => when > cutAt);
  const follows = first(
    'role',
    'old leader that follows',
    ({ node, role, at: when }) => node === oldLeader && role === 'follower' && when > healedAt,
  );
  const broken = trace.filter(({ kind }) => kind === 'violation').length;

  const [old, next] = [name(oldLeader), name(newLeader)];
  // Three decimals: at two, the request for votes and the election it wins read the same.
  const timed = (what: string, when: Micros): Row => ({ what, value: moment(when, 3), at: when });
  const amount = (what: string, value: string): Row => ({ what, value, at: null });
  const words: Readonly<Record<Linearizability['kind'], string>> = {
    linearizable: 'Every answer is explained by one order',
    violation: 'No one order explains every answer',
    undecided: 'Whether one order explains every answer was not decided',
  };

  return {
    seed: seedText(run.description.seed),
    stages: [
      {
        title: 'Start',
        rows: [
          timed('Five servers start as followers', 0 as Micros),
          timed(`${old} asks for votes in term\u00a0${String(oldStood.term)}`, oldStood.at),
          timed(`${old} wins and leads`, oldWon.at),
          timed(`${name(heard.client)} hears the first answer`, heard.at),
        ],
      },
      {
        title: 'The cut',
        rows: [
          timed(`${old} is cut off from the other four`, cutAt),
          timed(`${next} asks for votes in term\u00a0${String(newStood.term)}`, newStood.at),
        ],
      },
      {
        title: 'Recovery',
        rows: [
          timed(`${next} wins and leads`, newWon.at),
          timed(`${name(heardAfter.client)} hears the first answer since the cut`, heardAfter.at),
          timed('The cut is healed', healedAt),
          timed(`${old} learns of term\u00a0${String(follows.term)} and follows`, follows.at),
        ],
      },
      {
        title: 'The check',
        rows: [
          timed('The recording stops', stoppedAt),
          amount('Operations answered', answeredOf(run.operations).toLocaleString('en')),
          amount('Rules broken', broken === 0 ? 'none' : String(broken)),
        ],
      },
    ],
    verdict: words[run.linearizable.kind],
    length: at(stoppedAt),
    href: inTheLab(run),
  };
}

/** What the column of numbers is made from. */
export interface Numbers {
  /** Of the fifteen runs: the recorded one, the six of the slips and the eight that fail. */
  readonly events: number;
  /** Operations answered in them, and so read by the checker: each was asked for its verdict. */
  readonly answered: number;
  /** Of the code, of the built pages and in browsers; those that ask the live site are left out. */
  readonly tests: number;
  /** The planted bugs whose known run failed in this build as it is known to. */
  readonly caught: number;
  readonly bugs: number;
  /** Those of them that break a rule; the others only the checker sees. */
  readonly byRule: number;
  /** Those of them that random faults found. */
  readonly hunted: number;
  /** From the cut to the new leader, in the recorded run. */
  readonly recovery: number;
}

function count(): Numbers {
  const run = recordedRun();
  // Stops the build at the first bug that is not caught as it is known to be.
  const cases = casePages();
  if (cases.length !== PLANTED_BUGS.length) {
    throw new Error('not every planted bug has a case');
  }
  const runs = [
    { events: run.events, answered: answeredOf(run.operations) },
    ...slipRuns(),
    ...cases,
  ];
  const known = PLANTED_BUGS.map((bug) => KNOWN_RUNS[bug]);
  const { code, build, browser } = tests.sums;
  return {
    events: runs.reduce((sum, { events }) => sum + events, 0),
    answered: runs.reduce((sum, { answered }) => sum + answered, 0),
    tests: code + build + browser,
    caught: cases.length,
    bugs: PLANTED_BUGS.length,
    byRule: cases.filter(({ failure }) => failure.kind === 'rule').length,
    hunted: known.filter(({ found }) => found.by === 'hunt').length,
    recovery: newLeaderWins(run).at - run.cutAt,
  };
}

/** How the last campaign of random faults ended, in one sentence. */
export function outcome({ failed, undecided }: Campaign = campaign): string {
  if (undecided > 0) {
    return `${failed.toLocaleString('en')} failed, and ${counted(undecided, 'was', 'were')} not decided.`;
  }
  return failed === 0
    ? 'None broke a rule, and every history could be explained by one order of its operations.'
    : `${failed.toLocaleString('en')} failed.`;
}

let slips: readonly SlipRun[] | undefined;
let slip: Itinerary | undefined;
let numbered: Numbers | undefined;

// Each is computed once in a build or a test file, and then remembered.

/** The runs of six seeds in a row, with random faults, each to its end. */
export function slipRuns(): readonly SlipRun[] {
  slips ??= Array.from({ length: SLIPS }, (_, place) => slipRun(SEED.low + place));
  return slips;
}

export function itinerary(): Itinerary {
  slip ??= itineraryOf(recordedRun());
  return slip;
}

export function numbers(): Numbers {
  numbered ??= count();
  return numbered;
}
