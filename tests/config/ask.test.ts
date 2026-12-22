import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ask } from '../live/ask.ts';

const ADDRESS = 'https://site.test/';
const FAILED = new TypeError('fetch failed', { cause: new Error('Connect Timeout Error') });

/** Stands in for `fetch`: fails so many times, then gives `answer`. */
function failing(times: number, answer = new Response('here')) {
  let left = times;
  return vi.fn<typeof fetch>(() => {
    left -= 1;
    return left >= 0 ? Promise.reject(FAILED) : Promise.resolve(answer);
  });
}

describe('asking the live site', () => {
  let said: string[] = [];

  beforeEach(() => {
    said = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => said.push(line));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('asks once when the connection holds, and follows no redirect', async () => {
    const answer = new Response('here');
    const get = failing(0, answer);
    expect(await ask(ADDRESS, get, 0)).toBe(answer);
    expect(get.mock.calls).toEqual([[ADDRESS, { redirect: 'manual' }]]);
    expect(said).toEqual([]);
  });

  it.each([1, 2])('asks again when the connection fails %i times', async (times) => {
    const answer = new Response('here');
    const get = failing(times, answer);
    expect(await ask(ADDRESS, get, 0)).toBe(answer);
    expect(get).toHaveBeenCalledTimes(times + 1);
    const line = `${ADDRESS} did not connect (Connect Timeout Error): asking again`;
    expect(said).toEqual(Array.from({ length: times }, () => line));
  });

  // Where every address of a host fails, the cause is an error with a code and no message.
  it.each([
    {
      error: new TypeError('fetch failed', { cause: { message: '', code: 'ETIMEDOUT' } }),
      reason: 'ETIMEDOUT',
    },
    { error: new TypeError('fetch failed'), reason: 'fetch failed' },
    { error: 'gone', reason: 'gone' },
  ])('gives the reason "$reason"', async ({ error, reason }) => {
    const get = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(error)
      .mockResolvedValue(new Response());
    await ask(ADDRESS, get, 0);
    expect(said).toEqual([`${ADDRESS} did not connect (${reason}): asking again`]);
  });

  it('gives the failure itself after the third', async () => {
    const get = failing(3);
    await expect(ask(ADDRESS, get, 0)).rejects.toBe(FAILED);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it.each([404, 500, 503])('never asks again for an answer of %i', async (status) => {
    const get = failing(0, new Response('wrong', { status }));
    expect((await ask(ADDRESS, get, 0)).status).toBe(status);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('waits before it asks again', async () => {
    vi.useFakeTimers();
    try {
      const get = failing(1);
      const asked = ask(ADDRESS, get, 2_000);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(get).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(get).toHaveBeenCalledTimes(2);
      expect((await asked).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is the only way the live tests ask', () => {
    expect(readFileSync('tests/live/site.live.test.ts', 'utf8')).not.toMatch(/\bfetch\(/);
  });
});
