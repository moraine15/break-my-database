import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inWords } from '../../src/build/runs.ts';
import { campaign } from '../../src/content/campaign.ts';
import { SEEDS_WITHOUT_A_FAILURE } from '../../src/content/cases.ts';
import { tests } from '../../src/content/tests.ts';
import type { TestCounts } from '../../src/content/tests.ts';
import type { Shape } from '../../src/engine/check/explain.ts';
import { DEFAULT_BUDGET } from '../../src/engine/check/linearizable.ts';
import { MAX_EVENTS, MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { PLANTED_BUG_MISTAKES, PLANTED_BUGS } from '../../src/engine/raft/bugs.ts';
import { MAX_BATCH } from '../../src/engine/raft/step.ts';
import { invariantWords } from '../../src/engine/record/print.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';
import { HUNT_SEEDS } from '../../src/lab/hunt.ts';
import { SHRINK_RUNS, SNAPSHOT_EVERY } from '../../src/lab/session.ts';
import { site } from '../../src/site.config.ts';

// The README is written by hand. This holds what it says to the files that know: when one of its
// facts is out of date, the failure says what the README must say instead.

const readme = readFileSync('README.md', 'utf8');
const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
  scripts: Record<string, string>;
  devDependencies: Record<string, string>;
};
const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);

const counted: TestCounts['folders'] = tests.folders;
const grouped = (count: number): string => count.toLocaleString('en');

/** The rows of the first table under a heading, without its head, each as its cells. */
function table(heading: string): string[][] {
  const [, section = ''] = readme.split(`\n## ${heading}\n`);
  const [own = ''] = section.split('\n## ');
  return own
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .slice(2)
    .map((line) =>
      line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
}

/** Where each link and picture of the README leads. */
const targets = [...readme.matchAll(/\]\(([^)\s]+)\)/g)].map(([, target = '']) => target);
/** The names GitHub gives the headings of a Markdown file, for a link to lead to. */
const anchors = (file: string): string[] =>
  [...readFileSync(file, 'utf8').matchAll(/^#+ (.+)$/gm)].map(([, heading = '']) =>
    heading
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replaceAll(' ', '-'),
  );
/** The names a cell holds as code. */
const inCode = (cell = ''): string[] =>
  [...cell.matchAll(/`([^`]+)`/g)].map(([, name = '']) => name);
const blocks = [...readme.matchAll(/```sh\n([\s\S]*?)```/g)].map(([, block = '']) => block);
const withoutBlocks = readme.replace(/```[\s\S]*?```/g, '');
/** The README without its code, which may hold what its text may not. */
const prose = withoutBlocks.replace(/`[^`]*`/g, '');

describe('the numbers in the README', () => {
  it('are, for each folder of tests, the count in src/content/tests.json', () => {
    const rows = table('What the tests prove').map(([names, count = '']) => ({
      folders: inCode(names).map((name) => name.replace('tests/', '')),
      count,
    }));
    expect(rows.flatMap(({ folders }) => folders).sort()).toEqual(Object.keys(counted).sort());
    const wrong = rows.flatMap(({ folders, count }) => {
      const now = grouped(folders.reduce((sum, name) => sum + (counted[name] ?? 0), 0));
      return count === now
        ? []
        : [`the row of tests/${folders.join(', tests/')} must say ${now}, not ${count}`];
    });
    expect(wrong).toEqual([]);
  });

  it('are, for the last campaign, those in src/content/campaign.json', () => {
    const { seeds, events, operations, failed, undecided } = campaign;
    const says = `The last recorded campaign ran ${grouped(seeds)} seeds, ${grouped(events)} events and ${grouped(operations)} answered operations.`;
    expect(readme.includes(says), `the README must say: ${says}`).toBe(true);
    // What the campaign found, in the sentence after its size.
    const found =
      failed > 0
        ? `In ${grouped(failed)} of the seeds a run failed: docs/found-bugs.md has what was wrong.`
        : undecided > 0
          ? `It broke no rule. The checker could not decide ${grouped(undecided)} of the histories; every other one was linearizable.`
          : 'It broke no rule, and every history was linearizable.';
    expect(readme.includes(`${says} ${found}`), `after it, the README must say: ${found}`).toBe(
      true,
    );
  });

  it('are, for what the code limits, the values in the code', () => {
    const must = [
      `keeps a snapshot every ${grouped(SNAPSHOT_EVERY)} events`,
      `or after ${grouped(SHRINK_RUNS)} runs`,
      `over up to ${grouped(HUNT_SEEDS)} seeds`,
      `ends at ${grouped(MAX_RUN_MICROS / 1_000_000)} virtual seconds or ${grouped(MAX_EVENTS)} events`,
      `a budget of ${grouped(DEFAULT_BUDGET)} steps`,
    ];
    expect(must.filter((words) => !readme.includes(words))).toEqual([]);
  });
});

/** The number at this place of a file: "2_000" and "2000" are both 2,000. */
function numberIn(file: string, place: RegExp): number {
  const [, digits] = place.exec(readFileSync(file, 'utf8')) ?? [];
  if (digits === undefined) throw new Error(`${file} has no ${String(place)}`);
  return Number(digits.replaceAll('_', ''));
}

describe('what the README says of the tests and of the hunt', () => {
  it('has the numbers of the tests, the workflows and the tools it names', () => {
    const properties = 'tests/engine/raft/properties.test.ts';
    const [, runs = ''] =
      /const RUNS\b[^=]*= \[\n([\s\S]*?)\n\];/.exec(
        readFileSync('tests/e2e/engines.spec.ts', 'utf8'),
      ) ?? [];
    const whole = [...runs.matchAll(/^ {4}description: /gm)].length;
    const night = numberIn('.github/workflows/fuzz.yml', /fuzz\.ts --seconds (\d+)/) / 60;
    const must = [
      `through ${grouped(numberIn(properties, /ROUNDS = ([\d_]+)/))} rounds of ${grouped(numberIn(properties, /STEPS = ([\d_]+)/))} random steps`,
      `tries every order on ${grouped(numberIn('tests/engine/check/linearizable.test.ts', /round < (\d+_[\d_]+)/))} small histories`,
      `compute ${inWords(whole)} whole runs exactly as Node does`,
      `then ${grouped(numberIn('.github/workflows/ci.yml', /fuzz\.ts --seconds (\d+)/))} seconds of seeds with random faults`,
      `Every night it runs ${grouped(night)} minutes more`,
      `# ${grouped(numberIn('tools/fuzz.ts', /seeds \?\? '(\d+)'/))} seeds with random faults`,
    ];
    expect(must.filter((words) => !readme.includes(words))).toEqual([]);
  });

  it('has the seeds by which random faults caught a bug, and those in which they caught none', () => {
    const found = PLANTED_BUGS.map((bug) => KNOWN_RUNS[bug].found);
    const seeds = found.flatMap((each) => (each.by === 'hunt' ? [each.seedsTried] : []));
    const must = [
      `Random faults catch ${inWords(seeds.length)} of the ${inWords(found.length)} within the first ${inWords(Math.max(...seeds))} seeds.`,
      `In ${grouped(SEEDS_WITHOUT_A_FAILURE)} seeds each they catch none of the other ${inWords(found.length - seeds.length)}:`,
      `lacks at least ${grouped(MAX_BATCH)} of its old entries`,
    ];
    expect(must.filter((words) => !readme.includes(words))).toEqual([]);
  });

  // Whether a write is really gone is for the five rules: decision record 0010.
  it('promises of the checker what it says, and no more, as the site’s description does', () => {
    const promise = 'a checker tells you whether any answer was wrong.';
    expect(readme.split('\n')[2]).toContain(promise);
    expect(site.description).toContain(promise);
  });

  it('is, for the bug of the clocks, true of every run: no one server’s clock has to be slow', () => {
    const needs = readme.split('\n').filter((line) => line.startsWith('- `trust-the-clock` needs'));
    expect(needs).toEqual([
      '- `trust-the-clock` needs the clocks to drift so far apart that the leader’s lease outlasts the others’ promise, and a new leader to be elected while that lease still runs.',
    ]);
  });
});

it('the sentence decision record 0010 quotes is one that a test makes the checker say', () => {
  const record = readFileSync(
    'docs/decisions/0010-an-explanation-says-only-what-the-history-shows.md',
    'utf8',
  );
  const [, sentence = '', file = ''] = /in this form: "([^"]+)" [^`]*`([^`]+)`/.exec(record) ?? [];
  expect(sentence).toContain('and no later read saw');
  expect(readFileSync(file, 'utf8')).toContain(`"${sentence}"`);
});

describe('when the five rules are checked', () => {
  it('is after an event that may have changed a server, wherever it is said', () => {
    const said = tracked
      .filter((file) => file === 'README.md' || /^(docs|src)\/.*\.(md|astro|ts)$/.test(file))
      .flatMap((file) =>
        [
          ...readFileSync(file, 'utf8')
            .replaceAll(/\s+(?:\/\/ |\* )?/g, ' ')
            .matchAll(/after every event\b.{0,30}/gi),
        ].map(([words]) => `${file}: ${words}`),
      );
    expect(said.length).toBeGreaterThan(3);
    expect(said.filter((words) => !words.includes('that may have changed'))).toEqual([]);
  });
});

describe('the table of planted bugs in the README', () => {
  const shapes: Partial<Record<Shape, string>> = {
    'stale-read': 'a stale read',
    'failed-change-happened': 'a change reported as failed that happened',
  };

  it('has each bug with its mistake, and with what catches its known run', () => {
    expect(table('The eight planted bugs')).toEqual(
      PLANTED_BUGS.map((bug) => {
        const { fails } = KNOWN_RUNS[bug];
        const caught =
          fails.kind === 'rule'
            ? `Rule: ${invariantWords(fails.invariant)}`
            : `The checker: ${shapes[fails.shape] ?? fails.shape}`;
        return [`\`${bug}\``, PLANTED_BUG_MISTAKES[bug], caught];
      }),
    );
  });
});

describe('what the README names', () => {
  it('is every development dependency, each with its reason, and none that is gone', () => {
    const rows = table('Development dependencies');
    expect(rows.flatMap(([name]) => inCode(name)).sort()).toEqual(
      Object.keys(manifest.devDependencies).sort(),
    );
    expect(rows.filter(([, reason = '']) => reason === '')).toEqual([]);
  });

  it('is in the repository, wherever a link leads into it', () => {
    const inside = targets.filter((target) => !/^https?:/.test(target));
    expect(inside.length).toBeGreaterThan(0);
    const missing = inside.filter((target) => {
      const [path = '', part] = target.split('#');
      const file = path === '' ? 'README.md' : path;
      // Asked of git, which tells upper case from lower on every machine.
      if (!tracked.some((each) => each === file || each.startsWith(`${file}/`))) return true;
      return part !== undefined && file.endsWith('.md') && !anchors(file).includes(part);
    });
    expect(missing).toEqual([]);
  });

  it('is a script of this project or a program its packages bring, for each pnpm command', () => {
    const written = [...blocks.flatMap((block) => block.split('\n')), ...inCode(withoutBlocks)];
    const commands = written.filter((line) => line.startsWith('pnpm '));
    expect(commands.length).toBeGreaterThan(0);
    const unknown = commands.filter((command) => {
      const [, name = '', program = ''] = command.split(/\s+/);
      return name === 'exec'
        ? !existsSync(`node_modules/.bin/${program}`)
        : name !== 'install' && !(name in manifest.scripts);
    });
    expect(unknown).toEqual([]);
  });
});

describe('the words of the README', () => {
  it('have no stock section', () => {
    const headings = [...readme.matchAll(/^#+ (.+)$/gm)].map(([, heading = '']) => heading);
    expect(headings[0]).toBe('Break My Database');
    const stock =
      /^(features|roadmap|contributing|acknowledge?ments|getting started|table of contents)$/i;
    expect(headings.filter((heading) => stock.test(heading))).toEqual([]);
  });

  it('do not sell', () => {
    const selling =
      /\b(powerful|seamless(ly)?|robust|blazing(ly)?|lightning|effortless(ly)?|cutting-edge|state-of-the-art|world-class|next-generation|revolutionary|game-changing|innovative|elegant|beautiful(ly)?|awesome|amazing|simply|leverages?|unlocks?|supercharged?)\b/gi;
    expect(prose.match(selling) ?? []).toEqual([]);
  });

  it('are plain Markdown: no HTML, no emoji, and one badge at most', () => {
    // An address between angle brackets is a link, not a tag.
    expect(prose.match(/<(?!https?:)\/?[a-z!][^>]*>/gi) ?? []).toEqual([]);
    expect(prose.match(/\p{Extended_Pictographic}/gu) ?? []).toEqual([]);
    expect(targets.filter((target) => /badge|shields\.io/.test(target)).length).toBeLessThan(2);
  });
});
