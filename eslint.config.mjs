import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import astro from 'eslint-plugin-astro';
import tseslint from 'typescript-eslint';

// The engine has to compute the same run on every machine and in every
// browser. So inside src/engine there is no clock, no host API, no async code,
// and none of the Math functions whose rounding an engine is free to choose.
const hostGlobals = [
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

const outsideEngine = 'The engine imports nothing from outside src/engine.';

const enginePurity = {
  files: ['src/engine/**/*.ts', 'tests/lint/fixtures/engine/**/*.ts'],
  rules: {
    'no-restricted-globals': [
      'error',
      ...hostGlobals.map((name) => ({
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
    ],
    'no-restricted-syntax': [
      'error',
      { selector: ':function[async=true]', message: 'async: the engine is one synchronous loop.' },
      { selector: 'AwaitExpression', message: 'async: the engine is one synchronous loop.' },
      { selector: 'ForInStatement', message: 'for..in: iterate arrays and Maps with for..of.' },
      {
        selector: 'TryStatement',
        message: 'try: the engine never catches. An impossible state stops the run.',
      },
      {
        selector: "BinaryExpression[operator='**']",
        message: 'Math.pow: integer arithmetic only.',
      },
    ],
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          // A bare specifier: a package or a built-in module.
          { regex: '^[^.]', message: outsideEngine },
          // A relative path that leaves the engine for another part of the project.
          { regex: '(^|/)(lab|site|tools)/', message: outsideEngine },
        ],
      },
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
        projectService: { allowDefaultProject: ['tests/lint/fixtures/engine/*.ts'] },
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
);
