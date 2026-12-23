// Runs many seeds of the database with chaos on, each to its end, and stops at the first one that
// breaks a rule, whose answers no one order explains, or that stops the engine with an assertion.
// A seed whose history the checker cannot decide within its budget is named, and the run goes on.
// A seed it names is one `node tools/trace.ts --seed n` prints. With `--bug <name>` every run makes
// that planted mistake (src/engine/raft/bugs.ts), so the hunt is for the seed that shows it.
// With `--seconds n` it runs seeds until n seconds of real time have passed, looking at the clock
// only between seeds, so at least one seed always runs.
// With `--record <file>` it writes what the campaign found to that file, which the pages print
// from (src/content/campaign.ts). Such a campaign is at least 100 seeds with no planted bug, and
// it does not stop at a seed that fails: it names it, counts it and goes on to its end.
import { accessSync, constants, existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import type { Campaign } from '../src/content/campaign.ts';
import { MAX_RUN_MICROS } from '../src/engine/kernel/sim.ts';
import { micros } from '../src/engine/kernel/units.ts';
import { invariantWords, seconds } from '../src/engine/record/print.ts';
import { CHAOS, createRun, ENGINE_VERSION } from '../src/engine/run.ts';
import type { PlantedBug, Run } from '../src/engine/run.ts';
import { ownArguments, wholeNumber } from './arguments.ts';
import { describeSeed, LAST_SEED, parseBug, parseSeed, seedInBothForms } from './seeds.ts';

const USAGE =
  'usage: node tools/fuzz.ts [--seeds <1 to 100000> | --seconds <1 to 3600>] [--from <0 to 4294967295, or 0000-0000 to FFFF-FFFF>] [--bug <name>] [--record <file>]';
const MAX_SEEDS = 100_000;
const MAX_SECONDS = 3_600;
/** The fewest seeds of a campaign that is recorded. */
const LEAST_RECORDED = 100;

/** How long the fuzz goes on: so many seeds, or so much real time. */
type Length = { readonly seeds: number } | { readonly seconds: number };

interface Asked {
  readonly length: Length;
  readonly from: number;
  readonly bug: PlantedBug | null;
  /** The file the campaign is written to, or null. */
  readonly record: string | null;
}

/** What one seed's run gave. */
export interface Outcome {
  /** The lines that say what went wrong in it; none for a run with nothing wrong. */
  readonly found: readonly string[];
  readonly events: number;
  readonly answered: number;
  readonly undecided: boolean;
}

/** The seeds the command line asks for, or undefined if it asks for anything else. */
function seedsAsked(args: string[]): Asked | undefined {
  let values: Partial<Record<'seeds' | 'seconds' | 'from' | 'bug' | 'record', string[]>>;
  try {
    // An unknown option, a missing value or a stray word.
    ({ values } = parseArgs({
      args,
      options: {
        seeds: { type: 'string', multiple: true },
        seconds: { type: 'string', multiple: true },
        from: { type: 'string', multiple: true },
        bug: { type: 'string', multiple: true },
        record: { type: 'string', multiple: true },
      },
    }));
  } catch {
    return undefined;
  }
  const {
    seeds = [],
    seconds: times = [],
    from = ['1'],
    bug: bugs = [],
    record: files = [],
  } = values;
  // Said twice is not an answer, and a number of seeds and a length of time are two answers.
  if (seeds.length + times.length > 1 || from.length !== 1 || bugs.length > 1 || files.length > 1) {
    return undefined;
  }
  const length = lengthAsked(seeds[0], times[0]);
  const first = parseSeed(from[0]);
  const bug = bugs.length === 0 ? null : parseBug(bugs[0]);
  if (
    length === undefined ||
    first === undefined ||
    bug === undefined ||
    ('seeds' in length && first + length.seeds - 1 > LAST_SEED)
  ) {
    return undefined;
  }
  const [record = null] = files;
  // Refused now, not at the end of a campaign that may take hours.
  if (
    record !== null &&
    (bug !== null || ('seeds' in length && length.seeds < LEAST_RECORDED) || !canBeFile(record))
  ) {
    return undefined;
  }
  return { length, from: first, bug, record };
}

/**
 * Whether a file can be written under this name: it has one, in a folder that is there, and is none
 * itself; and the file, if it is there already, or else the folder, lets itself be written.
 */
function canBeFile(name: string): boolean {
  const isFolder = (path: string) =>
    statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  if (name === '' || /[/\\]$/.test(name) || !isFolder(dirname(name)) || isFolder(name)) {
    return false;
  }
  try {
    accessSync(existsSync(name) ? name : dirname(name), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** A length of time if one is given, else a number of seeds, 100 if none is given. */
function lengthAsked(seeds: string | undefined, time: string | undefined): Length | undefined {
  if (time !== undefined) {
    const given = wholeNumber(time, 1, MAX_SECONDS);
    return given === undefined ? undefined : { seconds: given };
  }
  const count = wholeNumber(seeds ?? '100', 1, MAX_SEEDS);
  return count === undefined ? undefined : { seeds: count };
}

/** The line that says which rule a run broke first, if it broke one. */
function brokenRule(name: string, run: Run): string | undefined {
  const [violation] = run.verdict().violations;
  if (violation === undefined) {
    return undefined;
  }
  const rule = invariantWords(violation.invariant);
  return `${name} broke a rule at ${seconds(violation.at)} s: ${rule}: ${violation.detail}`;
}

/** The run of one seed to its end, and what went wrong in it. */
function runSeed(seed: number, bug: PlantedBug | null): Outcome {
  const name = `seed ${seedInBothForms(seed)}`;
  let run: Run | undefined;
  try {
    // Nothing here prints a trace, and a run without one is the same run, only faster.
    run = createRun(describeSeed(seed, CHAOS, bug), { trace: false });
    run.runUntil(micros(MAX_RUN_MICROS));
  } catch (error) {
    // The engine never catches: an impossible state stops the run, and that is a finding too.
    // A rule the run broke before it stopped is reported first: it is what went wrong first.
    const message = error instanceof Error ? error.message : String(error);
    const stopped = `${name} stopped after ${String(run?.events() ?? 0)} events: ${message}`;
    const broken = run === undefined ? undefined : brokenRule(name, run);
    return outcome(run, broken === undefined ? [stopped] : [broken, stopped]);
  }
  const broken = brokenRule(name, run);
  if (broken !== undefined) {
    return outcome(run, [broken]);
  }
  const { explanation, linearizable } = run.verdict();
  return explanation === null
    ? { ...outcome(run, []), undecided: linearizable.kind === 'undecided' }
    : outcome(run, [`${name} is not linearizable: ${explanation.sentence}`]);
}

function outcome(run: Run | undefined, found: readonly string[]): Outcome {
  const answered = run?.operations().filter((operation) => operation.result !== null).length ?? 0;
  return { found, events: run?.events() ?? 0, answered, undecided: false };
}

/**
 * True once the fuzz has run as long as it was asked to; it is asked before each seed. A length of
 * time is never over before the first seed, however late the clock is first read.
 */
function lengthDone(length: Length, seeds: number, started: number): boolean {
  return 'seeds' in length
    ? seeds >= length.seeds
    : seeds > 0 && performance.now() - started >= length.seconds * 1_000;
}

/** `run` stands in for the runs in a test. */
export function fuzz({ length, from, bug, record }: Asked, run = runSeed): void {
  // Real time, which a tool may read; the engine never does.
  const started = performance.now();
  let seeds = 0;
  let events = 0;
  let answered = 0;
  let failed = 0;
  let undecided = 0;
  // A length of time ends at the last seed at the latest.
  for (let seed = from; seed <= LAST_SEED && !lengthDone(length, seeds, started); seed += 1) {
    const given = run(seed, bug);
    if (given.found.length > 0) {
      for (const line of given.found) {
        console.log(line);
      }
      const withBug = bug === null ? '' : ` --bug ${bug}`;
      console.log(`see it with: node tools/trace.ts --seed ${String(seed)}${withBug}`);
      process.exitCode = 1;
      if (record === null) {
        return;
      }
      failed += 1;
    }
    if (given.undecided) {
      console.log(`seed ${seedInBothForms(seed)} could not be decided within the budget`);
      undecided += 1;
    }
    events += given.events;
    answered += given.answered;
    seeds += 1;
  }
  console.log(
    `${String(seeds)} seeds from ${seedInBothForms(from)}, ${String(events)} events, ${String(answered)} operations answered`,
  );
  if (failed === 0) {
    console.log('no rule broken');
    console.log(
      undecided === 0
        ? 'every history linearizable'
        : `${String(seeds - undecided)} histories linearizable, ${String(undecided)} undecided`,
    );
  }
  if (record !== null) {
    writeCampaign(record, {
      day: new Date().toISOString().slice(0, 10),
      firstSeed: from,
      seeds,
      events,
      operations: answered,
      failed,
      undecided,
      engineVersion: ENGINE_VERSION,
    });
  }
}

/** Writes a campaign to its file, unless its time ran out before it had seeds enough. */
function writeCampaign(file: string, campaign: Campaign): void {
  if (campaign.seeds < LEAST_RECORDED) {
    console.error(
      `not recorded: a campaign is at least ${String(LEAST_RECORDED)} seeds, and this one ran ${String(campaign.seeds)}`,
    );
    process.exitCode = 1;
    return;
  }
  writeFileSync(file, `${JSON.stringify(campaign, null, 2)}\n`);
}

if (import.meta.main) {
  const asked = seedsAsked(ownArguments(process.argv.slice(2)));
  if (asked === undefined) {
    console.error(USAGE);
    process.exitCode = 2;
  } else {
    fuzz(asked);
  }
}
