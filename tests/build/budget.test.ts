import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

// The design's budget for the home page: its HTML and the stylesheets it links, compressed, under
// 60 KB. Fonts and pictures are counted on their own.
const BUDGET = 60 * 1024;

describe('the home page', () => {
  it('weighs under 60 KB compressed, HTML and stylesheets together', () => {
    const html = readFileSync('dist/index.html');
    const sheets = [...html.toString('utf8').matchAll(/<link rel="stylesheet" href="([^"]+)">/g)]
      .map((link) => link[1] ?? '')
      .filter((href) => href.startsWith('/'));
    expect(sheets.length).toBeGreaterThan(0);
    const weight = [html, ...sheets.map((href) => readFileSync(`dist${href}`))]
      .map((file) => gzipSync(file).length)
      .reduce((sum, size) => sum + size, 0);
    expect(weight).toBeLessThan(BUDGET);
  });
});

// Text only the engine's run loop holds (createRun's first check, in src/engine/run.ts).
const RUN_LOOP = 'a run is made from a description that was checked';

/** The files under /_astro/ that a script imports by name, statically. */
function imported(code: string): string[] {
  return [...code.matchAll(/(?:import|from)\s*["']\.\/([\w.-]+\.js)["']/g)].map(
    (found) => `/_astro/${found[1] ?? ''}`,
  );
}

/** Every script a built page loads, and every file those import, one level after another. */
function scriptsOf(file: string): Map<string, string> {
  const html = readFileSync(`dist/${file}`, 'utf8');
  const loaded = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((tag) => tag[1] ?? '');
  const seen = new Map<string, string>();
  for (let next = loaded; next.length > 0;) {
    const fresh = next.filter((src) => !seen.has(src));
    for (const src of fresh) seen.set(src, readFileSync(`dist${src}`, 'utf8'));
    next = fresh.flatMap((src) => imported(seen.get(src) ?? ''));
  }
  return seen;
}

/** The workers a page's scripts name: as a string, not loaded as a script. */
function workersOf(scripts: ReadonlyMap<string, string>): string[] {
  const code = [...scripts.values()].join('\n');
  return [...new Set(code.match(/\/_astro\/worker-[\w-]+\.js/g) ?? [])];
}

// All the script a live page takes, compressed: its own and the worker's.
const SCRIPT_BUDGET = 150 * 1024;

describe.each(['lab.html', 'index.html'])('the scripts of %s', (file) => {
  it('hold none of the run loop, which is in the worker alone', () => {
    const scripts = scriptsOf(file);
    expect(scripts.size).toBeGreaterThan(0);
    const workers = workersOf(scripts);
    expect(workers).toHaveLength(1);
    expect(readFileSync(`dist${workers[0] ?? ''}`, 'utf8')).toContain(RUN_LOOP);
    for (const [src, text] of scripts) {
      expect(text.includes(RUN_LOOP), src).toBe(false);
    }
  });

  it('weigh under 150 KB compressed, the worker with them', () => {
    const scripts = scriptsOf(file);
    const weight = [...scripts.keys(), ...workersOf(scripts)]
      .map((src) => gzipSync(readFileSync(`dist${src}`)).length)
      .reduce((sum, size) => sum + size, 0);
    expect(weight).toBeGreaterThan(0);
    expect(weight).toBeLessThan(SCRIPT_BUDGET);
  });
});

describe('the worker', () => {
  it('is one file for both pages, so that the Lab finds it fetched already', () => {
    expect(workersOf(scriptsOf('index.html'))).toEqual(workersOf(scriptsOf('lab.html')));
  });
});
