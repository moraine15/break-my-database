// What the three tools share in reading their command lines.

/**
 * The arguments after one leading `--`, which pnpm passes on when a script is run as `pnpm bench --
 * --runs 5`.
 */
export function ownArguments(argv: readonly string[]): string[] {
  return argv[0] === '--' ? argv.slice(1) : argv.slice();
}

/**
 * A whole number written in plain digits without a leading zero (or "0"), from `low` to `high`;
 * undefined for anything else.
 */
export function wholeNumber(
  text: string | undefined,
  low: number,
  high: number,
): number | undefined {
  // Signs, spaces, fractions, exponents and hex would all pass Number().
  if (text === undefined || !/^(0|[1-9][0-9]*)$/.test(text)) {
    return undefined;
  }
  const value = Number(text);
  return value >= low && value <= high ? value : undefined;
}
