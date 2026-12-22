import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tests } from '../../src/content/tests.ts';
import { countBrowser, countTests, outOfDate } from '../../tools/count-tests.ts';

/** A made-up list: each file, and how many tests the runner found in it. */
function listed(files: Record<string, number>): string[] {
  return Object.entries(files).flatMap(([file, count]) =>
    Array.from({ length: count }, () => file),
  );
}

const FILES = {
  'tests/repo/hygiene.test.ts': 3,
  'tests/engine/run.test.ts': 2,
  'tests/engine/assert.test.ts': 1,
  'tests/engine/raft/log.test.ts': 4,
  'tests/engine/raft/election.test.ts': 5,
  'tests/engine/kv/store.test.ts': 6,
  'tests/build/pages.test.ts': 7,
  'tests/live/site.live.test.ts': 8,
};

describe('counting tests', () => {
  it('counts each folder, each folder of the engine and the sums', () => {
    expect(countTests(listed(FILES), 9)).toEqual({
      folders: { build: 7, e2e: 9, engine: 18, live: 8, repo: 3 },
      engine: { kv: 6, raft: 9, top: 3 },
      sums: { code: 21, build: 7, browser: 9, live: 8 },
    });
  });

  it('gives the same text whatever order the runner lists the files in', () => {
    const list = listed(FILES);
    expect(JSON.stringify(countTests(list.toReversed(), 9))).toBe(
      JSON.stringify(countTests(list, 9)),
    );
  });

  // One spec holds a test for each engine it runs in; a `describe` is a suite inside a suite.
  it('counts a browser test once for each engine it runs in', () => {
    const report = {
      suites: [
        {
          specs: [{ tests: [{}, {}, {}] }],
          suites: [{ specs: [{ tests: [{}] }, { tests: [{}] }] }],
        },
        { specs: [{ tests: [{}] }] },
      ],
    };
    expect(countBrowser(report)).toBe(6);
  });

  it('says nothing when the file holds the counts', () => {
    const counts = countTests(listed(FILES), 9);
    expect(outOfDate(counts, counts)).toBeUndefined();
  });

  it('names in one line each count that is out of date, and how to bring it up to date', () => {
    const now = countTests(
      listed({ ...FILES, 'tests/engine/raft/log.test.ts': 5, 'tests/lab/session.test.ts': 1 }),
      9,
    );
    expect(outOfDate(countTests(listed(FILES), 9), now)).toBe(
      'src/content/tests.json is out of date: tests/engine/raft has 10 tests, not 9; tests/lab has 1, not 0. Bring it up to date with: pnpm build && pnpm count-tests',
    );
  });

  it('names a folder that is gone, and a sum that does not follow from the folders', () => {
    const now = countTests(listed(FILES), 9);
    const before = { ...now, folders: { ...now.folders, old: 2 } };
    expect(outOfDate(before, now)).toContain('tests/old has 0 tests, not 2.');
    expect(outOfDate({ ...now, sums: { ...now.sums, code: 22 } }, now)).toContain(
      'the sum "code" is 21, not 22.',
    );
  });
});

describe('the count command', () => {
  it.each([{ args: [] }, { args: ['--check'] }])(
    'asks for the build first, given $args',
    ({ args }) => {
      const folder = mkdtempSync(join(tmpdir(), 'no-build-'));
      try {
        const { status, stdout, stderr } = spawnSync(
          process.execPath,
          [resolve('tools/count-tests.ts'), ...args],
          { cwd: folder, encoding: 'utf8' },
        );
        expect(stderr).toBe('Build the site first: pnpm build\n');
        expect(stdout).toBe('');
        expect(status).toBe(1);
      } finally {
        rmSync(folder, { recursive: true });
      }
    },
  );
});

describe('the committed counts', () => {
  it('add up, each a whole number above zero', () => {
    const { folders, engine, sums } = tests;
    const add = (counts: Readonly<Record<string, number>>) =>
      Object.values(counts).reduce((sum, count) => sum + count, 0);
    for (const count of [folders, engine, sums].flatMap((group) => Object.values(group))) {
      expect(Number.isInteger(count) && count > 0).toBe(true);
    }
    expect(add(engine)).toBe(folders.engine);
    expect(add({ ...sums })).toBe(add(folders));
  });

  it('are written as the formatter writes them', () => {
    expect(readFileSync('src/content/tests.json', 'utf8')).toBe(
      `${JSON.stringify(tests, null, 2)}\n`,
    );
  });
});
