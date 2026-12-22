import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { campaign } from '../../src/content/campaign.ts';
import { tests } from '../../src/content/tests.ts';
import type { TestCounts } from '../../src/content/tests.ts';
import type { Shape } from '../../src/engine/check/explain.ts';
import { PLANTED_BUG_MISTAKES, PLANTED_BUGS } from '../../src/engine/raft/bugs.ts';
import { invariantWords } from '../../src/engine/record/print.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';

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
    // The sentence after it is true of a campaign that found nothing and decided everything.
    expect(readme.includes('It broke no rule, and every history was linearizable.')).toBe(
      failed === 0 && undecided === 0,
    );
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
    // Asked of git, which tells upper case from lower on every machine.
    const missing = inside.filter(
      (path) => !tracked.some((file) => file === path || file.startsWith(`${path}/`)),
    );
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
