import counts from './tests.json' with { type: 'json' };

// How many tests there are. tools/count-tests.ts writes tests.json from the test runners' own
// lists, and `pnpm check` fails when a count in it is out of date. A test counts once for each of
// its cases, and a browser test once for each browser engine it runs in.

export interface TestCounts {
  /** By folder under `tests`. */
  readonly folders: Readonly<Record<string, number>>;
  /** By folder under `tests/engine`; `top` is the files directly in it. */
  readonly engine: Readonly<Record<string, number>>;
  readonly sums: {
    /** The tests of the code, which the check runs before the build. */
    readonly code: number;
    /** The tests of the built site. */
    readonly build: number;
    readonly browser: number;
    /** The tests that ask the deployed site. */
    readonly live: number;
  };
}

export const tests = counts satisfies TestCounts;
