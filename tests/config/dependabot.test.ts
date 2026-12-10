import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const rules = readFileSync('.github/dependabot.yml', 'utf8');

/** The kinds of update Dependabot is told not to propose for one package. */
function ignoredUpdates(name: string): string[] {
  const block =
    new RegExp(
      `dependency-name: ${name}\\n((?:\\s+(?:update-types:|- version-update:\\S+)\\n)+)`,
    ).exec(rules)?.[1] ?? '';
  return [...block.matchAll(/version-update:(\S+)/g)].map((match) => match[1] ?? '');
}

describe('Dependabot rules', () => {
  it('waits seven days before proposing an update, for packages and for actions', () => {
    expect(rules.match(/default-days: 7/g)).toHaveLength(2);
  });

  it('does not propose a TypeScript release the lint tools reject', () => {
    expect(ignoredUpdates('typescript')).toEqual(['semver-major', 'semver-minor']);
  });

  it('keeps the Node types on the major version of the runtime', () => {
    expect(ignoredUpdates("'@types/node'")).toEqual(['semver-major']);
  });
});
