import { describe, expect, it } from 'vitest';
import { onGitHub } from '../../src/build/repository.ts';

describe('a link into the code', () => {
  it('leads to a file, or to a folder, on the main branch', () => {
    expect(onGitHub('src/engine/run.ts')).toBe(
      'https://github.com/moraine15/break-my-database/blob/main/src/engine/run.ts',
    );
    expect(onGitHub('tests/engine/raft')).toBe(
      'https://github.com/moraine15/break-my-database/tree/main/tests/engine/raft',
    );
  });

  it('stops the build where nothing has that name', () => {
    expect(() => onGitHub('src/engine/gone.ts')).toThrow(
      'a page links to "src/engine/gone.ts", which is not in the repository',
    );
  });
});
