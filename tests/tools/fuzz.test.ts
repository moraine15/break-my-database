import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import { CHAOS, createRun, ENGINE_VERSION } from '../../src/engine/run.ts';

// Runs the tool the way a person does: plain Node, no test runner in between.
function fuzz(...args: string[]) {
  return spawnSync(process.execPath, ['tools/fuzz.ts', ...args], { encoding: 'utf8' });
}

describe('the fuzz command', { timeout: 60_000 }, () => {
  it('runs seeds under plain Node and reports them clean', () => {
    const { status, stdout, stderr } = fuzz('--seeds', '3');
    expect(stderr).toBe('');
    expect(status).toBe(0);
    const lines = stdout.trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^3 seeds from 1 \(0000-0001\), \d+ events, \d+ operations answered$/);
    expect(lines[1]).toBe('no rule broken');
    expect(lines[2]).toBe('every history linearizable');
  });

  it('computes the same runs as the test runner', () => {
    const run = createRun({
      engineVersion: ENGINE_VERSION,
      plantedBug: null,
      chaos: CHAOS,
      seed: { high: 0, low: 7 },
      interventions: [],
    });
    run.runUntil(micros(MAX_RUN_MICROS));
    const [first] = fuzz('--seeds', '1', '--from', '7').stdout.split('\n');
    expect(first).toMatch(/^1 seeds from 7 \(0000-0007\), \d+ events, /);
    expect(first?.split(', ')[1]).toBe(`${String(run.events())} events`);
  });

  it('takes a first seed in the form the site prints', () => {
    const [first] = fuzz('--seeds', '1', '--from', '0000-000A').stdout.split('\n');
    const [again] = fuzz('--seeds', '1', '--from', '0000-000a').stdout.split('\n');
    expect(first).toMatch(/^1 seeds from 10 \(0000-000A\), \d+ events, /);
    expect(again).toBe(first);
  });

  it('takes its arguments after a -- as well', () => {
    expect(fuzz('--', '--seeds', '1').status).toBe(0);
  });

  it.each([
    { args: ['--seeds', '0'] },
    { args: ['--seeds', 'many'] },
    { args: ['--seeds', '100001'] },
    { args: ['--seeds', '01'] },
    { args: ['--from', '-1'] },
    { args: ['--from', '4294967295', '--seeds', '2'] },
    { args: ['--from', 'FFFF-FFFF', '--seeds', '2'] },
    { args: ['--from', '9C41-07E'] },
    { args: ['--from', '0x9c4107e2'] },
    { args: ['--seeds'] },
    { args: ['--speed', '9'] },
    { args: ['extra'] },
    { args: ['--seeds', '2', '--seeds', '3'] },
  ])('answers $args with one line of usage and exit code 2', ({ args }) => {
    const { status, stdout, stderr } = fuzz(...args);
    expect(status).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe(
      'usage: node tools/fuzz.ts [--seeds <1 to 100000>] [--from <0 to 4294967295, or 0000-0000 to FFFF-FFFF>]\n',
    );
  });
});
