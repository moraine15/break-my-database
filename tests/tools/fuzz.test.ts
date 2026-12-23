import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { campaign } from '../../src/content/campaign.ts';
import { MAX_EVENTS, MAX_RUN_MICROS } from '../../src/engine/kernel/sim.ts';
import { micros } from '../../src/engine/kernel/units.ts';
import { invariantWords, seconds } from '../../src/engine/record/print.ts';
import { CHAOS, createRun, ENGINE_VERSION } from '../../src/engine/run.ts';
import type { PlantedBug, Run } from '../../src/engine/run.ts';
import { fuzz as fuzzWith } from '../../tools/fuzz.ts';
import type { Outcome } from '../../tools/fuzz.ts';
import { LAST_SEED } from '../../tools/seeds.ts';

// Runs the tool the way a person does: plain Node, no test runner in between.
function fuzz(...args: string[]) {
  return spawnSync(process.execPath, ['tools/fuzz.ts', ...args], { encoding: 'utf8' });
}

/** Chaos seed `low` with `bug`, run to its end by the test runner. */
function chaosRun(low: number, bug: PlantedBug): Run {
  const run = createRun({
    engineVersion: ENGINE_VERSION,
    plantedBug: bug,
    chaos: CHAOS,
    seed: { high: 0, low },
    interventions: [],
  });
  run.runUntil(micros(MAX_RUN_MICROS));
  return run;
}

const USAGE =
  'usage: node tools/fuzz.ts [--seeds <1 to 100000> | --seconds <1 to 3600>] [--from <0 to 4294967295, or 0000-0000 to FFFF-FFFF>] [--bug <name>] [--record <file>]\n';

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

  // The tool runs its seeds without a trace; its report is the one runs with a trace give.
  it('reports what runs made with a trace report', () => {
    let events = 0;
    let answered = 0;
    for (const low of [1, 2, 3]) {
      const run = createRun({
        engineVersion: ENGINE_VERSION,
        plantedBug: null,
        chaos: CHAOS,
        seed: { high: 0, low },
        interventions: [],
      });
      run.runUntil(micros(MAX_RUN_MICROS));
      events += run.events();
      answered += run.operations().filter((operation) => operation.result !== null).length;
    }
    expect(fuzz('--seeds', '3').stdout).toBe(
      [
        `3 seeds from 1 (0000-0001), ${String(events)} events, ${String(answered)} operations answered`,
        'no rule broken',
        'every history linearizable',
        '',
      ].join('\n'),
    );
  });

  it('takes a first seed in the form the site prints', () => {
    const [first] = fuzz('--seeds', '1', '--from', '0000-000A').stdout.split('\n');
    const [again] = fuzz('--seeds', '1', '--from', '0000-000a').stdout.split('\n');
    expect(first).toMatch(/^1 seeds from 10 \(0000-000A\), \d+ events, /);
    expect(again).toBe(first);
  });

  // Real time decides how many seeds run, so the test holds the form of the report, not its numbers.
  it('runs seeds for a length of time and says how many it ran', () => {
    const { status, stdout, stderr } = fuzz('--seconds', '2');
    expect(stderr).toBe('');
    expect(status).toBe(0);
    const lines = stdout.trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    const done = /^(\d+) seeds from 1 \(0000-0001\), \d+ events, \d+ operations answered$/.exec(
      lines[0] ?? '',
    );
    expect(Number(done?.[1])).toBeGreaterThanOrEqual(1);
    expect(lines[1]).toBe('no rule broken');
    expect(lines[2]).toBe('every history linearizable');
  });

  it('stops at a failing seed when it runs for a length of time', () => {
    const { status, stdout } = fuzz('--seconds', '60', '--bug', 'vote-for-anyone');
    expect(status).toBe(1);
    expect(stdout.trimEnd().split('\n').at(-1)).toBe(
      'see it with: node tools/trace.ts --seed 1 --bug vote-for-anyone',
    );
  });

  it('takes its arguments after a -- as well', () => {
    expect(fuzz('--', '--seeds', '1').status).toBe(0);
  });

  // Seed 4 is the first from 1 whose history the checker refuses with "read-from-memory" and no
  // rule broken, with a stale read (engine version 1).
  it('names the first seed whose history is not linearizable with a planted bug on', () => {
    const { status, stdout, stderr } = fuzz(
      '--seeds',
      '3',
      '--from',
      '4',
      '--bug',
      'read-from-memory',
    );
    expect(stderr).toBe('');
    expect(status).toBe(1);
    const run = chaosRun(4, 'read-from-memory');
    const { violations, explanation } = run.verdict();
    expect(violations).toEqual([]);
    expect(explanation?.shape).toBe('stale-read');
    expect(stdout.trimEnd().split('\n')).toEqual([
      `seed 4 (0000-0004) is not linearizable: ${explanation?.sentence ?? ''}`,
      'see it with: node tools/trace.ts --seed 4 --bug read-from-memory',
    ]);
  });

  it('names the first rule a seed broke with a planted bug on', () => {
    const { status, stdout, stderr } = fuzz('--seeds', '3', '--bug', 'vote-for-anyone');
    expect(stderr).toBe('');
    expect(status).toBe(1);
    const [violation] = chaosRun(1, 'vote-for-anyone').verdict().violations;
    if (violation === undefined) {
      throw new Error('seed 1 breaks no rule with "vote-for-anyone"');
    }
    const rule = `${invariantWords(violation.invariant)}: ${violation.detail}`;
    expect(stdout.trimEnd().split('\n')).toEqual([
      `seed 1 (0000-0001) broke a rule at ${seconds(violation.at)} s: ${rule}`,
      'see it with: node tools/trace.ts --seed 1 --bug vote-for-anyone',
    ]);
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
    { args: ['--bug', 'no-such-bug'] },
    { args: ['--bug', 'Read-From-Memory'] },
    { args: ['--bug'] },
    { args: ['--bug', 'apply-twice', '--bug', 'apply-twice'] },
    { args: ['--seconds', '0'] },
    { args: ['--seconds', '3601'] },
    { args: ['--seconds', '1.5'] },
    { args: ['--seconds'] },
    { args: ['--seeds', '5', '--seconds', '5'] },
    { args: ['--seconds', '5', '--seconds', '5'] },
    { args: ['--record'] },
    { args: ['--record', 'a.json', '--record', 'b.json'] },
    // Too few seeds to be a campaign, a planted bug, and a folder that is not there.
    { args: ['--seeds', '99', '--record', 'campaign.json'] },
    { args: ['--bug', 'apply-twice', '--record', 'campaign.json'] },
    { args: ['--record', 'no-such-folder/campaign.json'] },
    // No name, a folder in the file's place, and a file in the folder's.
    { args: ['--record', ''] },
    { args: ['--record', 'tests'] },
    { args: ['--record', 'no-such-folder/'] },
    { args: ['--record', 'package.json/campaign.json'] },
  ])('answers $args with one line of usage and exit code 2', ({ args }) => {
    const { status, stdout, stderr } = fuzz(...args);
    expect(status).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe(USAGE);
  });

  it('refuses at once a file that is there and cannot be written, and leaves it as it is', () => {
    const folder = mkdtempSync(join(tmpdir(), 'campaign-'));
    try {
      const file = join(folder, 'campaign.json');
      writeFileSync(file, 'kept', { mode: 0o444 });
      const { status, stdout, stderr } = fuzz('--seeds', '100', '--record', file);
      expect({ status, stdout, stderr }).toEqual({ status: 2, stdout: '', stderr: USAGE });
      expect(readFileSync(file, 'utf8')).toBe('kept');
      chmodSync(file, 0o644);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

// A hundred seeds take a minute or two, so here the runs are made up; the tool's own runs are held
// by the tests above.
describe('recording a campaign', () => {
  const CLEAN: Outcome = { found: [], events: 1_000, answered: 10, undecided: false };
  const asked = { length: { seeds: 120 }, from: 5_000, bug: null };
  let folder = '';
  let file = '';
  let said: string[] = [];

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'campaign-'));
    file = join(folder, 'campaign.json');
    said = [];
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 9, 23, 30), toFake: ['Date'] });
    vi.spyOn(console, 'log').mockImplementation((line: string) => said.push(line));
    vi.spyOn(console, 'error').mockImplementation((line: string) => said.push(line));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(folder, { recursive: true });
    process.exitCode = undefined;
  });

  const recorded = (): unknown => JSON.parse(readFileSync(file, 'utf8'));

  it('writes what it ran, and prints what it prints without', () => {
    fuzzWith({ ...asked, record: null }, () => CLEAN);
    const without = said;
    said = [];
    fuzzWith({ ...asked, record: file }, () => CLEAN);
    expect(said).toEqual(without);
    expect(recorded()).toEqual({
      day: '2027-01-09',
      firstSeed: 5_000,
      seeds: 120,
      events: 120_000,
      operations: 1_200,
      failed: 0,
      undecided: 0,
      engineVersion: ENGINE_VERSION,
    });
    expect(process.exitCode).toBeUndefined();
  });

  it('counts the histories the checker could not decide', () => {
    fuzzWith({ ...asked, record: file }, (seed) => ({ ...CLEAN, undecided: seed < 5_003 }));
    expect(recorded()).toMatchObject({ seeds: 120, failed: 0, undecided: 3 });
    expect(said.at(-1)).toBe('117 histories linearizable, 3 undecided');
  });

  // Without the option the tool stops at the first seed that fails.
  it('goes on past a seed that fails, names each, counts them and fails', () => {
    const run = (seed: number): Outcome =>
      seed === 5_001 || seed === 5_100
        ? {
            found: [`seed ${String(seed)} broke a rule`],
            events: 400,
            answered: 4,
            undecided: false,
          }
        : CLEAN;
    fuzzWith({ ...asked, record: file }, run);
    expect(recorded()).toMatchObject({
      seeds: 120,
      events: 118_800,
      operations: 1_188,
      failed: 2,
      undecided: 0,
    });
    expect(said).toEqual([
      'seed 5001 broke a rule',
      'see it with: node tools/trace.ts --seed 5001',
      'seed 5100 broke a rule',
      'see it with: node tools/trace.ts --seed 5100',
      '120 seeds from 5000 (0000-1388), 118800 events, 1188 operations answered',
    ]);
    expect(process.exitCode).toBe(1);
  });

  it('stops at the first seed that fails when it records nothing', () => {
    fuzzWith({ ...asked, record: null }, () => ({ ...CLEAN, found: ['broken'] }));
    expect(said).toEqual(['broken', 'see it with: node tools/trace.ts --seed 5000']);
  });

  it('records nothing when the time ran out before the hundredth seed, and says so', () => {
    fuzzWith(
      { length: { seconds: 1 }, from: LAST_SEED - 98, bug: null, record: file },
      () => CLEAN,
    );
    expect(existsSync(file)).toBe(false);
    expect(said.at(-1)).toBe('not recorded: a campaign is at least 100 seeds, and this one ran 99');
    expect(process.exitCode).toBe(1);
  });
});

describe('the committed campaign', () => {
  it('was run by the present engine', () => {
    expect(campaign.engineVersion).toBe(ENGINE_VERSION);
  });

  it('has whole numbers that make sense together', () => {
    const { day, firstSeed, seeds, events, operations, failed, undecided } = campaign;
    expect(new Date(day).toISOString().slice(0, 10)).toBe(day);
    for (const count of [firstSeed, seeds, events, operations, failed, undecided]) {
      expect(Number.isInteger(count) && count >= 0).toBe(true);
    }
    expect(seeds).toBeGreaterThanOrEqual(100);
    expect(firstSeed + seeds - 1).toBeLessThanOrEqual(LAST_SEED);
    expect(events).toBeGreaterThan(operations);
    expect(events).toBeLessThanOrEqual(seeds * MAX_EVENTS);
    expect(operations).toBeGreaterThan(seeds);
    expect(failed + undecided).toBeLessThanOrEqual(seeds);
  });
});
