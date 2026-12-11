import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import astro from 'eslint-plugin-astro';
import tseslint from 'typescript-eslint';

// The engine has to compute the same run on every machine and in every
// browser. Two things keep it so. Its own tsconfig.json shows the compiler the
// language and nothing else, so a browser or Node API has no name there. The
// rules below cover what the language itself offers and the engine may not
// use: the clock, chance, async code, and arithmetic or text handling whose
// result a browser is free to choose. They also name the commonest host APIs,
// for a clearer message than the compiler's. A relative path names its file
// with .ts because plain Node, which strips the types and runs the engine in
// tools, finds a file only by its full name.
const forbiddenGlobals = [
  'Date',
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
  'globalThis',
  'process',
  'console',
  'Intl',
  'WeakRef',
  'FinalizationRegistry',
  'Promise',
  'Worker',
  'SharedArrayBuffer',
  'Atomics',
  'structuredClone',
  'eval',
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

const synchronous = 'async: the engine is one synchronous loop.';
const integersOnly = '**: integer arithmetic only, the same as for Math.pow.';
const outsideEngine = 'The engine imports nothing from outside src/engine.';
const moduleState = 'let: no state at the top of a module. Two runs in one process would share it.';

const leavesEngine = [
  {
    regex: '^\\.{1,2}/.*(?<!\\.ts)$',
    message: 'A path inside the engine ends in .ts, so plain Node can load it.',
  },
  // A bare specifier: a package or a built-in module.
  { regex: '^[^.]', message: outsideEngine },
  // ".." anywhere but at the start of a path. Two in a row leave the engine
  // from any of its folders, and one in the middle hides where the path ends.
  { regex: '.\\.\\.(/|$)', message: outsideEngine },
];

const enginePurity = {
  files: ['src/engine/**/*.ts', 'tests/lint/fixtures/engine/**/*.ts'],
  // No comment in an engine file can switch a rule off.
  linterOptions: { noInlineConfig: true },
  rules: {
    'no-restricted-globals': [
      'error',
      ...forbiddenGlobals.map((name) => ({
        name,
        message: `${name}: the engine has no clock, no host and no output.`,
      })),
    ],
    'no-restricted-properties': [
      'error',
      { object: 'Math', property: 'random', message: 'Math.random: use the seeded generator.' },
      ...inexactMath.map((property) => ({
        object: 'Math',
        property,
        message: `Math.${property}: integer arithmetic only, so every browser computes the same run.`,
      })),
      ...localeMethods.map((property) => ({
        property,
        message: `${property}: the answer depends on the language the machine is set to.`,
      })),
    ],
    'no-restricted-syntax': [
      'error',
      { selector: ':function[async=true]', message: synchronous },
      { selector: 'AwaitExpression', message: synchronous },
      { selector: 'ForOfStatement[await=true]', message: synchronous },
      {
        selector: 'ImportExpression',
        message: 'import(): the engine names its imports at the top of the file.',
      },
      { selector: 'ForInStatement', message: 'for..in: iterate arrays and Maps with for..of.' },
      {
        selector: 'TryStatement',
        message: 'try: the engine never catches. An impossible state stops the run.',
      },
      { selector: "BinaryExpression[operator='**']", message: integersOnly },
      { selector: "AssignmentExpression[operator='**=']", message: integersOnly },
      { selector: "Program > VariableDeclaration[kind='let']", message: moduleState },
      {
        selector: "Program > ExportNamedDeclaration > VariableDeclaration[kind='let']",
        message: moduleState,
      },
      {
        selector: '[declare=true]',
        message: 'declare: it vouches for a name the compiler cannot see.',
      },
    ],
    'no-restricted-imports': ['error', { patterns: leavesEngine }],
    // Without a comparator, sort() orders numbers as text.
    '@typescript-eslint/require-array-sort-compare': 'error',
    // A reference directive would bring the browser's names back in.
    '@typescript-eslint/triple-slash-reference': [
      'error',
      { lib: 'never', path: 'never', types: 'never' },
    ],
  },
};

// A file directly in src/engine sits at its top, so any ".." leaves the engine.
const engineTopFolder = {
  files: ['src/engine/*.ts', 'tests/lint/fixtures/engine/*.ts'],
  rules: {
    'no-restricted-imports': [
      'error',
      { patterns: [...leavesEngine, { regex: '^\\.\\.(/|$)', message: outsideEngine }] },
    ],
  },
};

export default defineConfig(
  globalIgnores([
    'dist/',
    '.astro/',
    '.vercel/',
    'playwright-report/',
    'test-results/',
    'tests/lint/fixtures/',
  ]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  astro.configs.recommended,
  { files: ['**/*.astro', '**/*.mjs'], extends: [tseslint.configs.disableTypeChecked] },
  {
    files: ['tools/**/*.mjs'],
    languageOptions: { globals: { console: 'readonly', process: 'readonly', URL: 'readonly' } },
  },
  enginePurity,
  engineTopFolder,
);
