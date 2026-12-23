import { readFileSync } from 'node:fs';
import { checkLinearizable } from '../engine/check/linearizable.ts';
import type { Operation } from '../engine/clients/history.ts';
import { micros } from '../engine/kernel/units.ts';
import type { Micros } from '../engine/kernel/units.ts';
import type { PlantedBug } from '../engine/raft/bugs.ts';
import { encodeRunLink } from '../engine/record/link.ts';
import type { RunLink } from '../engine/record/link.ts';
import { seconds, seedText } from '../engine/record/print.ts';
import { createRun, SERVERS } from '../engine/run.ts';
import type { ClusterView } from '../engine/run.ts';
import { failureIn } from '../engine/search/hunt.ts';
import type { Failure } from '../engine/search/hunt.ts';
import { KNOWN_RUNS } from '../engine/search/known.ts';
import type { KnownFailure, KnownRun } from '../engine/search/known.ts';
import {
  CASE_ORDER,
  cases,
  FAULTS_LEFT_TODAY,
  SEEDS_WITHOUT_A_FAILURE,
  SHOWS_EARLIER,
} from '../content/cases.ts';
import type { Case } from '../content/cases.ts';
import { verdictSaid } from '../lab/tables.ts';
import type { Answer } from '../picture/geometry.ts';
import { createPictureModel } from '../picture/model.ts';
import type { Picture } from '../picture/model.ts';
import { called, moment } from '../picture/words.ts';
import { cutCode } from './case-code.ts';
import type { CodeCut } from './case-code.ts';
import { questions, VALUES } from './case-values.ts';
import type { Values } from './case-values.ts';
import { onGitHub } from './repository.ts';
import { stop } from './stop.ts';

// What the build works out for the eight case pages: each bug's known run is replayed to its end,
// held to failing as it is known to, and read for its picture, its link and every value in its
// words (case-values.ts); its code is cut from the source (case-code.ts).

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
  /** The answer that no order explains, for the picture to mark; null where a rule was broken. */
  readonly wrong: Answer | null;
  /** Of the whole run, at its end. */
  readonly fingerprint: number;
  readonly events: number;
  /** Its operations that got an answer, all read by the checker. */
  readonly answered: number;
}

const SECOND = 1_000_000;
const inMicros = (time: number): Micros => micros(Math.round(time * SECOND));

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
 * The answer the checker's sentence is about: it begins with the client that heard it, and the first
 * time in it is when.
 */
function wrongAnswer(bug: PlantedBug, sentence: string, operations: readonly Operation[]): Answer {
  const [, client, time] = /^(c\d)\b.*? at (\d+\.\d+) s\b/.exec(sentence) ?? [];
  for (const { client: asker, completedAt } of operations) {
    if (completedAt !== null && called(asker) === client && seconds(completedAt) === time) {
      return { client: asker, at: completedAt };
    }
  }
  return stop(bug, 'its run has no answer that its verdict begins with');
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
  const inFaults = (count: number): string =>
    `${String(count)} ${count === 1 ? 'fault' : 'faults'}`;
  const shared: Values = {
    // A run aimed by hand was tried on no seed: a sentence that asks for one stops the build.
    ...(found.by === 'hunt' ? { 'found.seeds': String(found.seedsTried) } : {}),
    faults: inFaults(description.interventions.length),
    'found.today': inFaults(FAULTS_LEFT_TODAY),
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
    wrong: failure.kind === 'rule' ? null : wrongAnswer(bug, failure.sentence, run.operations()),
    fingerprint: run.fingerprint(),
    events: run.events(),
    answered: run.operations().filter(({ result }) => result !== null).length,
  };
}

let remembered: readonly CasePage[] | undefined;

/** All eight in their order, computed once in a build or a test file and then remembered. */
export function casePages(): readonly CasePage[] {
  remembered ??= CASE_ORDER.map((bug) => casePage(bug));
  return remembered;
}
