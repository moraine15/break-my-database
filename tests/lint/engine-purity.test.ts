import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

const fixtures = 'tests/lint/fixtures/engine';
const outside = 'outside src/engine';

const languageNames = [
  'Date',
  'Intl',
  'Promise',
  'WeakRef',
  'FinalizationRegistry',
  'SharedArrayBuffer',
  'Atomics',
  'globalThis',
  'eval',
];

const hostNames = [
  'performance',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'queueMicrotask',
  'requestAnimationFrame',
  'crypto',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'navigator',
  'window',
  'document',
  'self',
  'process',
  'console',
  'Worker',
  'structuredClone',
];

const inexactMath = [
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'atan2',
  'sinh',
  'cosh',
  'tanh',
  'asinh',
  'acosh',
  'atanh',
  'exp',
  'expm1',
  'log',
  'log1p',
  'log2',
  'log10',
  'pow',
  'sqrt',
  'cbrt',
  'hypot',
];

const localeMethods = [
  'localeCompare',
  'toLocaleString',
  'toLocaleDateString',
  'toLocaleTimeString',
  'toLocaleUpperCase',
  'toLocaleLowerCase',
];

type Line = [code: string, says: string];

// One line of engine code for each thing the fence forbids, and a few words its
// report must contain. A rule or a name taken out of eslint.config.mjs fails
// its line here, so the fence cannot be loosened without this file saying so.
const forbidden: Line[] = [
  // A reference directive only counts at the top of a file, so it comes first.
  ['/// <reference lib="dom" />', 'triple slash reference'],
  ["import 'node:fs';", outside],
  ["import 'astro';", outside],
  ["import '../site.config';", outside],
  ["import './kernel/../../site.config';", outside],
  ["export * from '../build/helper';", outside],
  ["void import('./kernel/sibling');", 'import()'],
  ['declare const postMessage: (message: number) => void;', 'declare:'],
  ["import './kernel/sibling';", 'ends in .ts'],
  ["export * from './kernel/sibling';", 'ends in .ts'],
  ['let shared = 0;', 'let:'],
  ['export let exported = 0;', 'let:'],
  ...[...languageNames, ...hostNames].map((name): Line => [`void ${name};`, `${name}:`]),
  ['void Math.random;', 'Math.random:'],
  ...inexactMath.map((name): Line => [`void Math.${name};`, `Math.${name}:`]),
  ...localeMethods.map((name): Line => [`void ''.${name};`, name]),
  ['void (2 ** 3);', '**:'],
  ['let power = 2; power **= 3;', '**:'],
  ['void [3, 1, 2].sort();', "'compare' argument"],
  ['void [3, 1, 2].toSorted();', "'compare' argument"],
  ['async function later() {}', 'async:'],
  ['await 0;', 'async:'],
  ['for await (const item of []) void item;', 'async:'],
  ['for (const key in {}) void key;', 'for..in:'],
  ['try { void 0; } catch { void 0; }', 'try:'],
  // A comment may not switch a rule off. It comes last: where comments still
  // work, this one silences only itself.
  ['void Date; // eslint-disable-line no-restricted-globals', 'Date:'],
];

// From a folder inside the engine, one step up is still the engine.
const forbiddenFromFolder: Line[] = [
  ["import '../../site.config';", outside],
  ["import '../kernel/../../site.config';", outside],
];

const eslint = new ESLint({ ignore: false });

/** Lints the code as if it were the file at that path. Returns the reports for each line. */
async function lint(code: string, path: string): Promise<string[][]> {
  const [result] = await eslint.lintText(code, { filePath: path });
  const reports = code.split('\n').map((): string[] => []);
  for (const { line, message } of result?.messages ?? []) reports[line - 1]?.push(message);
  return reports;
}

/** The lines the fence let through. */
async function unreported(lines: Line[], path: string): Promise<string[]> {
  const reports = await lint(lines.map(([code]) => code).join('\n'), path);
  return lines
    .filter(([, says], index) => !reports[index]?.some((report) => report.includes(says)))
    .map(([code]) => code);
}

/** Type-checks a folder with its own tsconfig.json and returns what the compiler printed. */
function compile(folder: string): string {
  const { stdout } = spawnSync(
    process.execPath,
    ['node_modules/typescript/bin/tsc', '--project', folder, '--noEmit', '--pretty', 'false'],
    { encoding: 'utf8' },
  );
  return stdout;
}

const engineFiles = readdirSync('src/engine', { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => entry.name);

// The type-aware linter and the compiler each build a TypeScript program,
// which takes several seconds from cold.
describe('engine purity fence', { timeout: 60_000 }, () => {
  it('reports everything the engine may not use', async () => {
    expect(await unreported(forbidden, `${fixtures}/allowed.ts`)).toEqual([]);
  });

  it('reports a path that climbs out of a folder inside the engine', async () => {
    expect(await unreported(forbiddenFromFolder, `${fixtures}/kernel/sibling.ts`)).toEqual([]);
  });

  it('accepts integer arithmetic, plain data and imports inside the engine', async () => {
    const top = await lint(
      readFileSync(`${fixtures}/allowed.ts`, 'utf8'),
      `${fixtures}/allowed.ts`,
    );
    expect(top.flat()).toEqual([]);
    const folder = await lint(
      "import '../allowed.ts';\n\nexport const step = 1;\n",
      `${fixtures}/kernel/sibling.ts`,
    );
    expect(folder.flat()).toEqual([]);
  });

  describe('the compiler, which knows the language and nothing of any host', () => {
    let output = '';
    beforeAll(() => {
      output = compile(fixtures);
    });

    it('rejects every line that names a browser or Node API', () => {
      const count = readFileSync(`${fixtures}/host.ts`, 'utf8').trimEnd().split('\n').length;
      const rejected = new Set(
        [...output.matchAll(/host\.ts\((\d+),/g)].map((match) => Number(match[1])),
      );
      expect([...rejected].sort((a, b) => a - b)).toEqual(
        Array.from({ length: count }, (_, index) => index + 1),
      );
    });

    it('rejects a file from outside the folder and a JavaScript file', () => {
      expect(output).toMatch(/TS6059: File '[^']*src\/site\.config\.ts' is not under 'rootDir'/);
      expect(output).toMatch(/outside\.ts\(2,\d+\): error TS7016/);
    });

    it('rejects every line of syntax that plain Node cannot strip', () => {
      const rejected = new Set(
        [...output.matchAll(/unerasable\.ts\((\d+),\d+\): error TS1294/g)].map((match) =>
          Number(match[1]),
        ),
      );
      expect([...rejected].sort((a, b) => a - b)).toEqual([1, 2, 3]);
    });

    it('accepts the allowed files', () => {
      expect(output).not.toMatch(/(allowed|sibling)\.ts\(/);
    });
  });

  // The fixtures borrow these settings, except rootDir, which is each folder's own.
  it('shows the engine the language library and nothing else', () => {
    const settings = JSON.parse(readFileSync('src/engine/tsconfig.json', 'utf8')) as {
      compilerOptions: unknown;
    };
    expect(settings.compilerOptions).toEqual({
      lib: ['ES2023'],
      types: [],
      rootDir: '.',
      allowJs: false,
    });
  });

  it('holds only TypeScript source and its own compiler settings', () => {
    const strangers = engineFiles.filter(
      (name) => name !== 'tsconfig.json' && (!name.endsWith('.ts') || name.endsWith('.d.ts')),
    );
    expect(strangers).toEqual([]);
  });

  // Until Plan 2 writes the first engine file there is nothing to compile.
  it.skipIf(!engineFiles.some((name) => name.endsWith('.ts')))(
    'compiles under its own settings',
    () => {
      expect(compile('src/engine')).toBe('');
    },
  );
});
