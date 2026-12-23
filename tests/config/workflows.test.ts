import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const directory = '.github/workflows';
const workflows = readdirSync(directory).map((name) => `${directory}/${name}`);

/**
 * The script of every `run:` key, whether it opens its step or follows another key: its own line,
 * and the lines below it indented deeper than the key, as a block after `run: |` or `run: >` is.
 */
function scripts(text: string): string[] {
  const lines = text.split('\n');
  return lines.flatMap((line, at) => {
    const key = /^(\s*(?:-\s+)?)run:(.*)$/.exec(line);
    if (key === null) {
      return [];
    }
    const column = (key[1] ?? '').length;
    const below = lines.slice(at + 1);
    const end = below.findIndex(
      (next) => next.trim() !== '' && next.length - next.trimStart().length <= column,
    );
    const block = end === -1 ? below : below.slice(0, end);
    return [[key[2] ?? '', ...block].join('\n').trim()];
  });
}

/** The lines of one job, from its name to the next job or the end of the file. */
function job(text: string, name: string): string {
  const start = text.indexOf(`\n  ${name}:\n`);
  expect(start, name).toBeGreaterThan(0);
  const next = text.slice(start + 1).search(/\n {2}\S/);
  return next === -1 ? text.slice(start) : text.slice(start, start + 1 + next);
}

/** The `uses:` references of a workflow. */
function actions(text: string): string[] {
  return [...text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((match) => match[1] ?? '');
}

describe('CI workflows', () => {
  it('exist', () => {
    expect(workflows.length).toBeGreaterThan(0);
  });

  it('finds every script, a block under a step whose first key is another too', () => {
    const text = [
      'steps:',
      '      - run: one line',
      '      - name: a block',
      '        run: |',
      '          first line',
      '',
      '          second line',
      '        env:',
      '          A: b',
      '      - run: >',
      '          folded',
    ].join('\n');
    expect(scripts(text)).toEqual([
      'one line',
      '|\n          first line\n\n          second line',
      '>\n          folded',
    ]);
  });

  it.each(workflows)('%s pins every action and starts read-only', (file) => {
    const text = readFileSync(file, 'utf8');
    const used = actions(text);
    expect(used.length).toBeGreaterThan(0);
    for (const reference of used) {
      expect(reference, reference).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
    }
    expect(text).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(text).not.toMatch(/secrets\./);
    expect(text).not.toMatch(/pull_request_target/);
  });

  it('fuzzes for 90 seconds in the check job, after the check', () => {
    const steps = job(readFileSync(`${directory}/ci.yml`, 'utf8'), 'check');
    const check = steps.indexOf('\n      - run: pnpm check\n');
    const fuzz = steps.indexOf('\n      - run: node tools/fuzz.ts --seconds 90\n');
    expect(check).toBeGreaterThan(0);
    expect(fuzz).toBeGreaterThan(check);
  });

  describe('the nightly fuzz', () => {
    const read = (name: string) => readFileSync(`${directory}/${name}`, 'utf8');

    it('runs once a night, off the hour and the half hour, and when asked', () => {
      const text = read('fuzz.yml');
      expect(text).toMatch(/^name: fuzz$/m);
      const night =
        /^on:\n {2}schedule:\n {4}- cron: '(\d+) \d+ \* \* \*'\n {2}workflow_dispatch:\n\n/m.exec(
          text,
        );
      expect(night).not.toBeNull();
      expect(['0', '30']).not.toContain(night?.[1]);
    });

    it('never runs for a pull request', () => {
      expect(read('fuzz.yml')).not.toMatch(/pull_request/);
    });

    it('is one job with a time limit on the runner and the actions of the check', () => {
      const text = read('fuzz.yml');
      const ci = read('ci.yml');
      const jobs = text.slice(text.indexOf('\njobs:\n') + 1);
      expect(jobs.match(/^ {2}\S.*$/gm)).toEqual(['  fuzz:']);
      expect(text).toMatch(/^ {4}timeout-minutes: 40$/m);
      const runner = /^ {4}runs-on: .*$/m;
      expect(runner.exec(text)?.[0]).toBe(runner.exec(ci)?.[0]);
      expect(actions(text).length).toBeGreaterThan(0);
      expect(actions(ci)).toEqual(expect.arrayContaining(actions(text)));
    });

    it('reads nothing secret and puts no expression in a script', () => {
      const text = read('fuzz.yml');
      expect(text).not.toMatch(/secrets\./);
      // Nowhere in the file, so no script can hold one, however it is written.
      expect(text).not.toContain('${{');
      const run = scripts(text);
      expect(run.length).toBeGreaterThan(0);
      for (const script of run) {
        expect(script).not.toContain('${{');
      }
    });

    // The run number is read from the environment, so each night starts from seeds no night before
    // ran.
    it('fuzzes for 25 minutes from a first seed that moves with the run number', () => {
      expect(scripts(read('fuzz.yml'))).toContain(
        'node tools/fuzz.ts --seconds 1500 --from $(( GITHUB_RUN_NUMBER * 100000 ))',
      );
    });
  });

  describe('the live check', () => {
    const text = readFileSync(`${directory}/live-check.yml`, 'utf8');
    const live = job(text, 'live');
    const report = job(text, 'report');

    // Without LIVE=1 the live tests skip themselves and the job passes untested.
    it('asks the live site for real', () => {
      expect(live).toMatch(
        /^ {6}- run: pnpm test:live\n {8}timeout-minutes: \d+\n {8}env:\n {10}LIVE: '1'$/m,
      );
    });

    // GitHub cancels a job that runs out of its own time, and `failure()` is false for a cancelled
    // one. A step that runs out of its time fails.
    it('gives every step a limit, all together less than the job’s own', () => {
      const whole = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(live)?.[1]);
      const steps = [...live.matchAll(/^ {8}timeout-minutes: (\d+)$/gm)].map((step) =>
        Number(step[1]),
      );
      expect(steps).toHaveLength(live.match(/^ {6}- /gm)?.length ?? 0);
      expect(steps.reduce((sum, minutes) => sum + minutes, 0)).toBeLessThan(whole);
    });

    it('can be started by hand to fail, and says so to the test through the environment alone', () => {
      expect(text).toMatch(
        /^ {2}workflow_dispatch:\n {4}inputs:\n {6}fail_on_purpose:\n(?: {8}.*\n)* {8}type: boolean\n {8}default: false$/m,
      );
      expect(live).toMatch(/^ {10}FAIL_ON_PURPOSE: \$\{\{ inputs\.fail_on_purpose \}\}$/m);
      expect(text.match(/inputs\./g)).toHaveLength(1);
      expect(readFileSync('tests/live/site.live.test.ts', 'utf8')).toContain(
        "process.env.FAIL_ON_PURPOSE === 'true'",
      );
    });

    // `failure()` is false when the job before was skipped or cancelled.
    it('reports in a second job, only after the first has failed, within a time limit', () => {
      expect(text.slice(text.indexOf('\njobs:\n') + 1).match(/^ {2}\S.*$/gm)).toEqual([
        '  live:',
        '  report:',
      ]);
      expect(report).toMatch(/^ {4}needs: live\n {4}if: failure\(\)$/m);
      expect(report).toMatch(/^ {4}timeout-minutes: [1-5]$/m);
    });

    it('lets the report write issues and nothing else, and the check nothing', () => {
      expect(report).toMatch(/^ {4}permissions:\n {6}issues: write\n {4}\S/m);
      expect(text.match(/: write\b/g)).toHaveLength(1);
      expect(live).not.toMatch(/permissions:/);
    });

    it('reports with one script, no action and no expression in the script', () => {
      expect(actions(report)).toEqual([]);
      const run = scripts(report);
      expect(run).toHaveLength(1);
      expect(run[0]).not.toContain('${{');
      // The run's own token, and nothing else, is put in by an expression.
      expect(report.match(/\$\{\{.*?\}\}/g)).toEqual(['${{ github.token }}']);
      expect(report).toMatch(/^ {10}TITLE: The live check failed$/m);
      expect(run[0]).toContain('gh issue comment');
      expect(run[0]).toContain('gh issue create');
      expect(run[0]).toContain('LIVE=1 pnpm test:live');
      expect(run[0]).toContain('or the check itself could not run');
    });

    it('looks for an open issue by its title, one report at a time', () => {
      const [script] = scripts(report);
      // No filter by author: gh's plain list finds nothing for an app, and takes that for success.
      expect(script).toContain(
        'gh issue list --repo "$GITHUB_REPOSITORY" --state open --limit 1000 \\\n',
      );
      expect(script).not.toMatch(/--(app|author)\b/);
      expect(script).toContain('select(.title == env.TITLE)');
      expect(report).toMatch(/^ {4}concurrency: live-check-report$/m);
    });
  });
});
