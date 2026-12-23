import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import { CALM, CHAOS, createRun, ENGINE_VERSION } from '../../src/engine/run.ts';
import { invariantWords, seconds } from '../../src/engine/record/print.ts';
import { failureOf } from '../../src/engine/search/hunt.ts';
import { KNOWN_RUNS } from '../../src/engine/search/known.ts';

// Runs the tool the way a person does: plain Node, no test runner in between. A whole run prints
// far more than the default megabyte a spawned process may write.
function trace(...args: string[]) {
  return spawnSync(process.execPath, ['tools/trace.ts', ...args], {
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
  });
}

/** The last three lines: how far the run got and its fingerprint, the rules, the checker's answer. */
const lastLines = (stdout: string): string[] => stdout.trimEnd().split('\n').slice(-3);
const endLine = (stdout: string): string => lastLines(stdout)[0] ?? '';

describe('the trace command', { timeout: 60_000 }, () => {
  it('prints a run as lines of text', () => {
    const { status, stdout, stderr } = trace('--seed', '1', '--calm', '--until', '1');
    expect(stderr).toBe('');
    expect(status).toBe(0);
    const lines = stdout.trimEnd().split('\n');
    expect(lines[0]).toBe('  0.000000  n1 is a follower in term 0');
    expect(lines.some((line) => line.endsWith('is the leader of term 1'))).toBe(true);
    const events = lines.slice(0, -3);
    expect(events.filter((line) => !/^ *\d+\.\d{6}$/.test(line.slice(0, 10)))).toEqual([]);
    expect(lines.at(-3)).toMatch(/^\d+ events to \d+\.\d{6} s, fingerprint [0-9a-f]{8}$/);
    expect(lines.at(-2)).toBe('no rule broken');
    expect(lines.at(-1)).toBe('linearizable');
  });

  it('prints the same run as the test runner computes', () => {
    const run = createRun({
      engineVersion: ENGINE_VERSION,
      plantedBug: null,
      chaos: CALM,
      seed: { high: 0, low: 1 },
      interventions: [],
    });
    run.runUntil(micros(MAX_RUN_MICROS));
    const print = run.fingerprint().toString(16).padStart(8, '0');
    expect(endLine(trace('--seed', '1', '--calm').stdout)).toMatch(
      new RegExp(`, fingerprint ${print}$`),
    );
  });

  it('takes a seed in the form the site prints, in either letter case', () => {
    const plain = trace('--seed', '2621507554', '--calm', '--until', '1').stdout;
    expect(plain).not.toBe('');
    expect(trace('--seed', '9C41-07E2', '--calm', '--until', '1').stdout).toBe(plain);
    expect(trace('--seed', '9c41-07e2', '--calm', '--until', '1').stdout).toBe(plain);
  });

  it('runs with chaos unless told to be calm', () => {
    const { stdout } = trace('--seed', '1', '--until', '30');
    expect(stdout).toContain('fault: ');
  });

  it('runs with a planted bug on and ends with the sentence that says why no order fits', () => {
    const run = createRun({
      engineVersion: ENGINE_VERSION,
      plantedBug: 'read-from-memory',
      chaos: CHAOS,
      seed: { high: 0, low: 4 },
      interventions: [],
    });
    run.runUntil(micros(MAX_RUN_MICROS));
    const { explanation } = run.verdict();
    expect(explanation?.shape).toBe('stale-read');
    const { status, stdout, stderr } = trace('--seed', '4', '--bug', 'read-from-memory');
    expect(stderr).toBe('');
    expect(status).toBe(0);
    const print = run.fingerprint().toString(16).padStart(8, '0');
    expect(endLine(stdout)).toMatch(new RegExp(`, fingerprint ${print}$`));
    expect(stdout.trimEnd().split('\n').at(-1)).toBe(explanation?.sentence);
  });

  it('runs the known run of a planted bug, faults and broken rule included', () => {
    const { description } = KNOWN_RUNS['count-old-terms'];
    const run = createRun(description);
    run.runUntil(micros(MAX_RUN_MICROS));
    const [violation] = run.verdict().violations;
    const { status, stdout, stderr } = trace('--known', 'count-old-terms');
    expect(stderr).toBe('');
    expect(status).toBe(0);
    const print = run.fingerprint().toString(16).padStart(8, '0');
    expect(endLine(stdout)).toMatch(new RegExp(`, fingerprint ${print}$`));
    expect(stdout).toContain('  2.001653  fault: cut off n2\n');
    expect(violation?.invariant).toBe('leader-completeness');
    expect(stdout).toContain(`  VIOLATION leader completeness: ${violation?.detail ?? ''}\n`);
  });

  // Its clients heard nothing wrong: without the line before it, "linearizable" would be the end.
  it('says which rule was broken before the checker’s answer', () => {
    expect(lastLines(trace('--known', 'forget-the-vote').stdout).slice(1)).toEqual([
      '1 rule broken: one leader per term, at 0.168318 s',
      'linearizable',
    ]);
  });

  it('names every rule that was broken, each at its first time', () => {
    const run = createRun(KNOWN_RUNS['keep-the-wrong-tail'].description);
    run.runUntil(micros(MAX_RUN_MICROS));
    const { violations } = run.verdict();
    expect(violations.length).toBeGreaterThan(1);
    const [, rules] = lastLines(trace('--known', 'keep-the-wrong-tail').stdout);
    expect(rules).toBe(
      `${String(violations.length)} rules broken: ${violations
        .map(({ invariant, at }) => `${invariantWords(invariant)}, at ${seconds(at)} s`)
        .join('; ')}`,
    );
  });

  it('ends the known run of a bug only the checker sees with its sentence', () => {
    const failure = failureOf(KNOWN_RUNS['trust-the-clock'].description);
    if (failure?.kind !== 'not-linearizable') {
      throw new Error('the known run of "trust-the-clock" is linearizable');
    }
    const { status, stdout } = trace('--known', 'trust-the-clock');
    expect(status).toBe(0);
    expect(stdout.trimEnd().split('\n').at(-1)).toBe(failure.sentence);
  });

  it.each([
    { args: [] },
    { args: ['--seed'] },
    { args: ['--seed', 'x'] },
    { args: ['--seed', '4294967296'] },
    { args: ['--seed', '9C41-07E'] },
    { args: ['--seed', '0000-0000-9C41-07E2'] },
    { args: ['--seed', '1', '--until', '0'] },
    { args: ['--seed', '1', '--until', '121'] },
    { args: ['--seed', '1', '--loud'] },
    { args: ['--seed', '1', '--calm', '--calm'] },
    { args: ['--seed', '1', '--bug', 'no-such-bug'] },
    { args: ['--seed', '1', '--bug'] },
    { args: ['--seed', '1', '--bug', 'apply-twice', '--bug', 'apply-twice'] },
    { args: ['--known'] },
    { args: ['--known', 'nothing-like-it'] },
    { args: ['--known', 'apply-twice', '--known', 'apply-twice'] },
    { args: ['--known', 'apply-twice', '--seed', '1'] },
    { args: ['--known', 'apply-twice', '--calm'] },
    { args: ['--known', 'apply-twice', '--bug', 'apply-twice'] },
    { args: ['--known', 'apply-twice', '--until', '0'] },
  ])('answers $args with one line of usage and exit code 2', ({ args }) => {
    const { status, stdout, stderr } = trace(...args);
    expect(status).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe(
      'usage: node tools/trace.ts --seed <0 to 4294967295, or 0000-0000 to FFFF-FFFF> [--calm] [--until <1 to 120>] [--bug <name>], or --known <name> [--until <1 to 120>]\n',
    );
  });
});
