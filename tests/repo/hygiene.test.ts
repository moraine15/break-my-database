import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' });
const tracked = git('ls-files').split('\n').filter(Boolean);

describe('repository hygiene', () => {
  it('tracks no environment or key files', () => {
    const forbidden = /(^|\/)(\.env(\..*)?|.*\.(pem|pfx|p12|key)|id_(rsa|ed25519)(\.pub)?)$/;
    expect(tracked.filter((file) => forbidden.test(file))).toEqual([]);
  });

  it('tracks no build output or dependency folders', () => {
    const forbidden =
      /^(node_modules|dist|\.astro|\.vercel|playwright-report|test-results|coverage)\//;
    expect(tracked.filter((file) => forbidden.test(file))).toEqual([]);
  });

  // `git add -A` takes whatever is lying in the folder: an editor's settings,
  // notes, a log. A new name at the top has to be written here first.
  it('tracks nothing at the top of the repository that is not named here', () => {
    const expected = [
      '.editorconfig',
      '.gitattributes',
      '.github',
      '.gitignore',
      '.nvmrc',
      '.prettierignore',
      '.prettierrc.json',
      'LICENSE',
      'README.md',
      'SECURITY.md',
      'astro.config.ts',
      'docs',
      'eslint.config.mjs',
      'package.json',
      'playwright.config.ts',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'public',
      'src',
      'tests',
      'tools',
      'tsconfig.json',
      'vercel.json',
      'vitest.config.ts',
    ];
    const top = new Set(tracked.map((file) => file.split('/')[0] ?? ''));
    expect([...top].sort()).toEqual(expected.sort());
    expect(tracked.filter((file) => /^docs\/(?!decisions\/)/.test(file))).toEqual([]);
  });

  it('stores every text file with LF endings', () => {
    const lines = git('ls-files', '--eol').split('\n');
    expect(lines.filter((line) => /^i\/(crlf|mixed)/.test(line))).toEqual([]);
  });

  it('keeps the package-manager safety settings', () => {
    const settings = readFileSync('pnpm-workspace.yaml', 'utf8');
    expect(settings).toMatch(/^minimumReleaseAge: 10080$/m);
    expect(settings).not.toMatch(/dangerouslyAllowAllBuilds/);
    expect(settings).not.toMatch(/strictDepBuilds: false/);
  });

  it('ships no runtime dependencies', () => {
    const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    expect(Object.keys(manifest.dependencies ?? {})).toEqual([]);
  });

  it('runs every folder of tests from the full check', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: { check: string; 'test:live': string };
    };
    const files = readdirSync('tests', { recursive: true, encoding: 'utf8' });
    const folders = new Set(
      files.flatMap((file) => /^([^/\\]+)[/\\].*\.test\.ts$/.exec(file)?.[1] ?? []),
    );
    // The live tests need the deployed site, so they keep a command of their own.
    const command = (folder: string): string =>
      folder === 'live' ? scripts['test:live'] : scripts.check;
    const leftOut = [...folders].filter((folder) => !command(folder).includes(`tests/${folder}`));
    expect(leftOut).toEqual([]);
  });
});
