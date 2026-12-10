import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint({ ignore: false });

async function messages(file: string): Promise<string[]> {
  const [result] = await eslint.lintFiles([file]);
  return (result?.messages ?? []).map((message) => message.message);
}

describe('engine purity fence', () => {
  it('rejects clocks, randomness, timers, host APIs, async code, try and outside imports', async () => {
    const found = await messages('tests/lint/fixtures/engine/forbidden.ts');
    for (const name of [
      'node:fs',
      '../lab/draw',
      'Date',
      'performance',
      'setTimeout',
      'Math.random',
      'Math.sin',
      'Math.pow',
      'crypto',
      'console',
      'fetch',
      'async',
      'for..in',
      'try',
    ]) {
      expect(
        found.some((message) => message.includes(name)),
        name,
      ).toBe(true);
    }
  });

  it('accepts integer arithmetic and plain data structures', async () => {
    expect(await messages('tests/lint/fixtures/engine/allowed.ts')).toEqual([]);
  });
});
