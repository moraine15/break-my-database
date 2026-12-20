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

describe("the Lab page's script", () => {
  it('holds none of the run loop, which is in the worker alone', () => {
    const html = readFileSync('dist/lab.html', 'utf8');
    const loaded = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((tag) => tag[1] ?? '');
    expect(loaded.length).toBeGreaterThan(0);
    // Every script the page loads, and every file those import, one level after another.
    const seen = new Set<string>();
    for (let next = loaded; next.length > 0;) {
      const fresh = next.filter((src) => !seen.has(src));
      for (const src of fresh) seen.add(src);
      next = fresh.flatMap((src) => imported(readFileSync(`dist${src}`, 'utf8')));
    }
    const code = [...seen].map((src) => readFileSync(`dist${src}`, 'utf8'));

    // The worker's file is named in the page's script as a string, and is not loaded as a script.
    const workers = new Set(code.join('\n').match(/\/_astro\/worker-[\w-]+\.js/g) ?? []);
    expect(workers.size).toBe(1);
    const worker = readFileSync(`dist${[...workers][0] ?? ''}`, 'utf8');
    expect(worker).toContain(RUN_LOOP);
    for (const [place, text] of code.entries()) {
      expect(text.includes(RUN_LOOP), [...seen][place]).toBe(false);
    }
  });
});
