import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import { CHAOS, createRun, ENGINE_VERSION } from '../../src/engine/run.ts';

// Runs the tool the way a person does: plain Node, no test runner in between.
function bench(...args: string[]) {
  return spawnSync(process.execPath, ['tools/bench.ts', ...args], { encoding: 'utf8' });
}

describe('the benchmark command', { timeout: 60_000 }, () => {
  it('runs under plain Node, without a warning, and reports a speed', () => {
    const { status, stdout, stderr } = bench('--runs', '2');
    expect(stderr).toBe('');
    expect(status).toBe(0);
    const lines = stdout.trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^2 runs, \d+ events, \d+ ms$/);
    expect(lines[1]).toMatch(/^[1-9]\d* events per second$/);
    expect(lines[2]).toMatch(/^first run [0-9a-f]{8}$/);
  });

  it('computes the same run under plain Node as under the test runner', () => {
    const run = createRun({
      engineVersion: ENGINE_VERSION,
      plantedBug: null,
      chaos: CHAOS,
      seed: { high: 0, low: 1 },
      interventions: [],
    });
    run.runUntil(micros(MAX_RUN_MICROS));
    const print = run.fingerprint().toString(16).padStart(8, '0');
    expect(bench('--runs', '1').stdout).toContain(`first run ${print}`);
  });

  it('takes its arguments after a -- as well', () => {
    expect(bench('--', '--runs', '1').status).toBe(0);
  });

  it.each([
    { args: ['--runs', '0'] },
    { args: ['--runs', 'many'] },
    { args: ['--runs', '1000000'] },
    { args: ['--runs', '2.5'] },
    { args: ['--runs'] },
    { args: ['--speed', '9'] },
    { args: ['extra'] },
    { args: ['--runs', '1', '--runs', '2'] },
    { args: ['--runs', '007'] },
  ])('answers $args with one line of usage and exit code 2', ({ args }) => {
    const { status, stdout, stderr } = bench(...args);
    expect(status).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe('usage: node tools/bench.ts [--runs <1 to 1000>]\n');
  });
});
