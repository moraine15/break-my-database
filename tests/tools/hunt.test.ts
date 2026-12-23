import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { faultText, invariantWords, seconds } from '../../src/engine/record/print.ts';
import { CHAOS, ENGINE_VERSION, SERVERS } from '../../src/engine/run.ts';
import type { RunDescription } from '../../src/engine/run.ts';
import { failureOf } from '../../src/engine/search/hunt.ts';
import { createShrink } from '../../src/engine/search/shrink.ts';

// Runs the tool the way a person does: plain Node, no test runner in between.
function hunt(...args: string[]) {
  return spawnSync(process.execPath, ['tools/hunt.ts', ...args], { encoding: 'utf8' });
}

const USAGE =
  'usage: node tools/hunt.ts --bug <name, or none> [--seeds <1 to 100000>] [--from <0 to 4294967295, or 0000-0000 to FFFF-FFFF>] [--shrink <0 to 2000>]\n';

// Seed 1 breaks a rule with "vote-for-anyone": the first seed the hunt tries
// (src/engine/search/known.ts).
const SEED_ONE: RunDescription = {
  engineVersion: ENGINE_VERSION,
  plantedBug: 'vote-for-anyone',
  chaos: CHAOS,
  seed: { high: 0, low: 1 },
  interventions: [],
};

describe('the hunt command', { timeout: 60_000 }, () => {
  it('names the seed it found, then how small the run it shrank to is and how it fails', () => {
    const { status, stdout, stderr } = hunt(
      '--bug',
      'vote-for-anyone',
      '--seeds',
      '3',
      '--shrink',
      '20',
    );
    expect(stderr).toBe('');
    expect(status).toBe(1);
    const failure = failureOf(SEED_ONE);
    if (failure?.kind !== 'rule') {
      throw new Error('seed 1 breaks no rule with "vote-for-anyone"');
    }
    const [found, smallest, fails, chaos, ...faults] = stdout.trimEnd().split('\n');
    const rule = `${invariantWords(failure.invariant)}: ${failure.detail}`;
    expect(found).toBe(
      `seed 1 (0000-0001) after 1 seeds: broke a rule at ${seconds(failure.at)} s: ${rule}`,
    );
    const summary =
      /^smallest so far: (\d+) faults, fails by (\d+\.\d{6}) s, after (\d+) runs$/.exec(
        smallest ?? '',
      );
    expect(summary).not.toBeNull();
    const [, count = '', , runs = ''] = summary ?? [];
    expect(Number(runs)).toBeGreaterThan(0);
    expect(Number(runs)).toBeLessThanOrEqual(20);
    // The shrunk run breaks the same rule, maybe at another time and with other words.
    expect(fails).toMatch(
      new RegExp(`^broke a rule at \\d+\\.\\d{6} s: ${invariantWords(failure.invariant)}: `),
    );
    expect(chaos).toMatch(/^message chaos (on|off)$/);
    expect(faults).toHaveLength(Number(count));
    for (const line of faults) {
      expect(line).toMatch(/^\d+\.\d{6} {2}\S/);
    }
  });

  it('gives the smallest run the shrinker gives: how it fails, its switches and its faults', () => {
    const { status, stdout } = hunt('--bug', 'vote-for-anyone', '--seeds', '1', '--shrink', '3');
    expect(status).toBe(1);
    const failure = failureOf(SEED_ONE);
    if (failure === undefined) {
      throw new Error('seed 1 does not fail with "vote-for-anyone"');
    }
    const shrink = createShrink(SEED_ONE, failure, 3);
    for (let turn = 0; turn < 3; turn += 1) {
      shrink.next();
    }
    const best = shrink.best();
    if (best.failure.kind !== 'rule') {
      throw new Error('the shrunk run breaks a rule');
    }
    const rule = `${invariantWords(best.failure.invariant)}: ${best.failure.detail}`;
    expect(stdout.trimEnd().split('\n').slice(1)).toEqual([
      `smallest so far: ${String(best.faults)} faults, fails by ${seconds(best.failsBy)} s, after ${String(best.runs)} runs`,
      `broke a rule at ${seconds(best.failure.at)} s: ${rule}`,
      `message chaos ${best.description.chaos.messages ? 'on' : 'off'}`,
      ...best.description.interventions.map(
        ({ at, fault }) => `${seconds(at)}  ${faultText(fault, SERVERS)}`,
      ),
    ]);
  });

  it('gives the sentence of a shrunk run the checker refuses', () => {
    // Seed 1 of "read-from-memory" is one the checker refuses (src/engine/search/known.ts).
    const { status, stdout } = hunt('--bug', 'read-from-memory', '--seeds', '1', '--shrink', '2');
    expect(status).toBe(1);
    const description: RunDescription = { ...SEED_ONE, plantedBug: 'read-from-memory' };
    const failure = failureOf(description);
    if (failure === undefined) {
      throw new Error('seed 1 does not fail with "read-from-memory"');
    }
    const shrink = createShrink(description, failure, 2);
    for (let turn = 0; turn < 2; turn += 1) {
      shrink.next();
    }
    const best = shrink.best();
    if (best.failure.kind !== 'not-linearizable') {
      throw new Error('the checker refuses the shrunk run');
    }
    expect(stdout.trimEnd().split('\n').slice(1, 4)).toEqual([
      `smallest so far: ${String(best.faults)} faults, fails by ${seconds(best.failsBy)} s, after ${String(best.runs)} runs`,
      best.failure.sentence,
      'message chaos on',
    ]);
  });

  it('says so when it finds nothing, and exits 0', () => {
    const { status, stdout, stderr } = hunt('--bug', 'none', '--seeds', '2', '--from', '0000-0003');
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(stdout).toBe('no failure in 2 seeds\n');
  });

  it('names the run aimed at a bug that random faults miss, when it finds nothing', () => {
    const { status, stdout } = hunt('--bug', 'forget-the-vote', '--seeds', '1');
    expect(status).toBe(0);
    expect(stdout).toBe(
      'no failure in 1 seeds\na run aimed at this bug is known: node tools/trace.ts --known forget-the-vote\n',
    );
  });

  it('names no such run for a bug the hunt finds', () => {
    // Seed 3 is one of the seeds of "read-from-memory" the checker does not catch.
    const { status, stdout } = hunt('--bug', 'read-from-memory', '--from', '3', '--seeds', '1');
    expect(status).toBe(0);
    expect(stdout).toBe('no failure in 1 seeds\n');
  });

  it('prints only the seed it found with --shrink 0, and takes its arguments after a --', () => {
    const { status, stdout } = hunt('--', '--bug', 'vote-for-anyone', '--shrink', '0');
    expect(status).toBe(1);
    expect(stdout).toMatch(/^seed 1 \(0000-0001\) after 1 seeds: broke a rule at [^\n]+\n$/);
  });

  it.each([
    { args: [] },
    { args: ['--seeds', '3'] },
    { args: ['--bug', 'nothing-like-it'] },
    { args: ['--bug', 'Vote-For-Anyone'] },
    { args: ['--bug'] },
    { args: ['--bug', 'none', '--bug', 'none'] },
    { args: ['--bug', 'none', '--seeds', '0'] },
    { args: ['--bug', 'none', '--seeds', '100001'] },
    { args: ['--bug', 'none', '--seeds', '01'] },
    { args: ['--bug', 'none', '--shrink', '2001'] },
    { args: ['--bug', 'none', '--shrink', '-1'] },
    { args: ['--bug', 'none', '--from', 'FFFF-FFFF', '--seeds', '2'] },
    { args: ['--bug', 'none', '--from', '0x1'] },
    { args: ['--bug', 'none', 'extra'] },
  ])('answers $args with one line of usage and exit code 2', ({ args }) => {
    const { status, stdout, stderr } = hunt(...args);
    expect(status).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe(USAGE);
  });
});
