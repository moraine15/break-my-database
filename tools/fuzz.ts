// Runs many seeds of the database with chaos on, each to its end, and stops at the first one that
// breaks a rule, whose answers no one order explains, or that stops the engine with an assertion.
// A seed whose history the checker cannot decide within its budget is named, and the run goes on.
// A seed it names is one `node tools/trace.ts --seed n` prints.
import { parseArgs } from 'node:util';
import { MAX_RUN_MICROS } from '../src/engine/kernel/sim.ts';
import { micros } from '../src/engine/kernel/units.ts';
import { invariantWords, seconds } from '../src/engine/record/print.ts';
import { CHAOS, createRun } from '../src/engine/run.ts';
import type { Run } from '../src/engine/run.ts';
import { ownArguments, wholeNumber } from './arguments.ts';
import { describeSeed, LAST_SEED, parseSeed, seedInBothForms } from './seeds.ts';

const USAGE =
  'usage: node tools/fuzz.ts [--seeds <1 to 100000>] [--from <0 to 4294967295, or 0000-0000 to FFFF-FFFF>]';
const MAX_SEEDS = 100_000;

interface Asked {
  readonly seeds: number;
  readonly from: number;
}

/** The seeds the command line asks for, or undefined if it asks for anything else. */
function seedsAsked(args: string[]): Asked | undefined {
  let values: { seeds?: string[]; from?: string[] };
  try {
    // An unknown option, a missing value or a stray word.
    ({ values } = parseArgs({
      args,
      options: {
        seeds: { type: 'string', multiple: true },
        from: { type: 'string', multiple: true },
      },
    }));
  } catch {
    return undefined;
  }
  const { seeds = ['100'], from = ['1'] } = values;
  // Said twice is not an answer.
  if (seeds.length !== 1 || from.length !== 1) {
    return undefined;
  }
  const count = wholeNumber(seeds[0], 1, MAX_SEEDS);
  const first = parseSeed(from[0]);
  if (count === undefined || first === undefined || first + count - 1 > LAST_SEED) {
    return undefined;
  }
  return { seeds: count, from: first };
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

/** The run of one seed to its end, or the lines that say what went wrong in it. */
function runSeed(seed: number): { readonly run: Run } | { readonly found: readonly string[] } {
  const name = `seed ${seedInBothForms(seed)}`;
  let run: Run | undefined;
  try {
    run = createRun(describeSeed(seed, CHAOS, null));
    run.runUntil(micros(MAX_RUN_MICROS));
  } catch (error) {
    // The engine never catches: an impossible state stops the run, and that is a finding too.
    // A rule the run broke before it stopped is reported first: it is what went wrong first.
    const message = error instanceof Error ? error.message : String(error);
    const stopped = `${name} stopped after ${String(run?.events() ?? 0)} events: ${message}`;
    const broken = run === undefined ? undefined : brokenRule(name, run);
    return { found: broken === undefined ? [stopped] : [broken, stopped] };
  }
  const broken = brokenRule(name, run);
  if (broken !== undefined) {
    return { found: [broken] };
  }
  const { explanation } = run.verdict();
  return explanation === null
    ? { run }
    : { found: [`${name} is not linearizable: ${explanation.sentence}`] };
}

function fuzz({ seeds, from }: Asked): void {
  let events = 0;
  let answered = 0;
  let undecided = 0;
  for (let seed = from; seed < from + seeds; seed += 1) {
    const outcome = runSeed(seed);
    if ('found' in outcome) {
      for (const line of outcome.found) {
        console.log(line);
      }
      console.log(`see it with: node tools/trace.ts --seed ${String(seed)}`);
      process.exitCode = 1;
      return;
    }
    if (outcome.run.verdict().linearizable.kind === 'undecided') {
      console.log(`seed ${seedInBothForms(seed)} could not be decided within the budget`);
      undecided += 1;
    }
    events += outcome.run.events();
    answered += outcome.run.operations().filter((operation) => operation.result !== null).length;
  }
  console.log(
    `${String(seeds)} seeds from ${seedInBothForms(from)}, ${String(events)} events, ${String(answered)} operations answered`,
  );
  console.log('no rule broken');
  console.log(
    undecided === 0
      ? 'every history linearizable'
      : `${String(seeds - undecided)} histories linearizable, ${String(undecided)} undecided`,
  );
}

const asked = seedsAsked(ownArguments(process.argv.slice(2)));
if (asked === undefined) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  fuzz(asked);
}
