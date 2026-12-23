// Counts the tests, and writes the counts to src/content/tests.json, which the pages print from.
// It counts nothing itself: Vitest and Playwright each list the tests they would run, and run none.
// Vitest runs the test files to find a test's cases, and the tests of the build have a case for
// each built page, so the site must have been built. With `--check` it writes nothing, and fails
// with one line if a count in the file is out of date.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { promisify } from 'node:util';
import type { TestCounts } from '../src/content/tests.ts';
import { ownArguments } from './arguments.ts';

const USAGE = 'usage: node tools/count-tests.ts [--check]';
const FILE = 'src/content/tests.json';

/** As much of a suite in Playwright's JSON report as the count needs; the report is one too. */
export interface BrowserSuite {
  readonly suites?: readonly BrowserSuite[];
  /** A spec holds one test for each project that runs it. */
  readonly specs?: readonly { readonly tests: readonly unknown[] }[];
}

export function countBrowser(suite: BrowserSuite): number {
  const own = (suite.specs ?? []).reduce((sum, spec) => sum + spec.tests.length, 0);
  return (suite.suites ?? []).reduce((sum, inner) => sum + countBrowser(inner), own);
}

/** How often each name comes, in the names' order. */
function tally(names: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const name of names.toSorted()) {
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

/**
 * `files` has the file of every test Vitest lists, once for each test, as
 * "tests/engine/run.test.ts"; `browser` is how many tests Playwright lists.
 */
export function countTests(files: readonly string[], browser: number): TestCounts {
  const paths = files.map((file) => file.split('/').slice(1));
  const folders = tally([
    ...paths.map(([folder = '']) => folder),
    ...Array.from({ length: browser }, () => 'e2e'),
  ]);
  const { build = 0, live = 0 } = folders;
  return {
    folders,
    engine: tally(
      paths
        .filter(([folder]) => folder === 'engine')
        .map(([, inner = '', file]) => (file === undefined ? 'top' : inner)),
    ),
    sums: { code: files.length - build - live, build, browser, live },
  };
}

/** Each count under the name a person knows it by. The engine's own total is left to its folders. */
function named({ folders, engine, sums }: TestCounts): Map<string, number> {
  return new Map([
    ...Object.entries(folders)
      .filter(([name]) => name !== 'engine')
      .map(([name, count]) => [`tests/${name}`, count] as const),
    ...Object.entries(engine).map(
      ([name, count]) =>
        [name === 'top' ? 'tests/engine itself' : `tests/engine/${name}`, count] as const,
    ),
    ...Object.entries({ ...sums, engine: folders.engine ?? 0 }).map(
      ([name, count]) => [`the sum "${name}"`, count] as const,
    ),
  ]);
}

/** The line that says which counts of the file are out of date, or undefined if none is. */
export function outOfDate(file: TestCounts, now: TestCounts): string | undefined {
  const before = named(file);
  const after = named(now);
  const wrong = [...new Set([...before.keys(), ...after.keys()])]
    .map((name) => ({ name, was: before.get(name) ?? 0, is: after.get(name) ?? 0 }))
    .filter(({ was, is }) => was !== is);
  // The sums follow from the folders: they are named only when no folder explains them.
  const folders = wrong.filter(({ name }) => name.startsWith('tests/'));
  const said = (folders.length > 0 ? folders : wrong).map(({ name, was, is }, place) =>
    name.startsWith('tests/')
      ? `${name} has ${String(is)}${place === 0 ? ' tests' : ''}, not ${String(was)}`
      : `${name} is ${String(is)}, not ${String(was)}`,
  );
  return said.length === 0
    ? undefined
    : `${FILE} is out of date: ${said.join('; ')}. Bring it up to date with: pnpm build && pnpm count-tests`;
}

const run = promisify(execFile);

/** What one of the runners prints, as the JSON it is. */
async function list(...args: string[]): Promise<unknown> {
  const { stdout } = await run(process.execPath, args, {
    // The tests of the live site are listed only when they are switched on. None is run.
    env: { ...process.env, LIVE: '1' },
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

/** The folders of the tests of the code, from the script that runs them. */
function codeFolders(): string[] {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
    scripts: { test: string };
  };
  return scripts.test.split(' ').filter((word) => word.startsWith('tests/'));
}

async function countNow(): Promise<TestCounts> {
  const [found, browser] = await Promise.all([
    // Static parsing would count a test with many cases once. Listing runs no test, so the files
    // can share their workers, which takes a quarter of the time.
    list(
      'node_modules/vitest/vitest.mjs',
      'list',
      ...codeFolders(),
      'tests/build',
      'tests/live',
      '--no-static-parse',
      '--no-isolate',
      '--json',
    ),
    list('node_modules/@playwright/test/cli.js', 'test', '--list', '--reporter=json'),
  ]);
  const files = (found as { file: string }[]).map(({ file }) =>
    relative('.', file).replaceAll('\\', '/'),
  );
  return countTests(files, countBrowser(browser as BrowserSuite));
}

async function main(args: string[]): Promise<void> {
  const check = args[0] === '--check';
  if (args.length > (check ? 1 : 0)) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (!existsSync('dist')) {
    console.error('Build the site first: pnpm build');
    process.exitCode = 1;
    return;
  }
  const now = await countNow();
  const { code, build, browser, live } = now.sums;
  if (check) {
    const wrong = outOfDate(JSON.parse(readFileSync(FILE, 'utf8')) as TestCounts, now);
    if (wrong !== undefined) {
      console.error(wrong);
      process.exitCode = 1;
      return;
    }
  } else {
    writeFileSync(FILE, `${JSON.stringify(now, null, 2)}\n`);
  }
  console.log(
    `${FILE}: ${String(code)} tests of the code, ${String(build)} of the build, ${String(browser)} in browsers, ${String(live)} of the live site`,
  );
}

if (import.meta.main) {
  await main(ownArguments(process.argv.slice(2)));
}
