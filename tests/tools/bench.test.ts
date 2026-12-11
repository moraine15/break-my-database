import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { createChatter, runToEnd } from '../support/chatter.ts';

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
    expect(lines[0]).toMatch(/^2 runs, 120000 events, \d+ ms$/);
    expect(lines[1]).toMatch(/^[1-9]\d* events per second$/);
    expect(lines[2]).toMatch(/^first run [0-9a-f]{8}$/);
  });

  it('computes the same run under plain Node as under the test runner', () => {
    const chatter = createChatter({
      seed: { high: 0, low: 1 },
      chaos: true,
      interventions: [],
      servers: 5,
      clients: 4,
    });
    runToEnd(chatter);
    const print = chatter.sim.fingerprint().toString(16).padStart(8, '0');
    expect(bench('--runs', '1').stdout).toContain(`first run ${print}`);
  });

  it.each([
    { args: ['--runs', '0'] },
    { args: ['--runs', 'many'] },
    { args: ['--runs', '1000000'] },
    { args: ['--runs', '2.5'] },
    { args: ['--runs'] },
    { args: ['--speed', '9'] },
    { args: ['extra'] },
  ])('answers $args with one line of usage and exit code 2', ({ args }) => {
    const { status, stdout, stderr } = bench(...args);
    expect(status).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe('usage: node tools/bench.ts [--runs <1 to 1000>]\n');
  });
});
