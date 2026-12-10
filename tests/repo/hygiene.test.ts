import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
});
