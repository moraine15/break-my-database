import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' });
const tracked = git('ls-files').split('\n').filter(Boolean);
const secretName =
  /(^|\/)(\.env(\..*)?|\.envrc|\.netrc|.*\.(pem|pfx|p12|key|jks|keystore)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?)$/i;
const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
  packageManager: string;
  scripts: Record<string, string>;
  dependencies?: Record<string, string>;
};

/** Whether `script` runs the folder `tests/<folder>`, and not merely one whose name begins so. */
function runsFolder(script: string, folder: string): boolean {
  const path = `tests/${folder}`;
  return script.includes(`${path} `) || script.endsWith(path);
}

describe('repository hygiene', () => {
  it('tracks no environment or key files', () => {
    expect(tracked.filter((file) => secretName.test(file))).toEqual([]);
  });

  it('knows a secret by its name, in any letter case', () => {
    const secrets = [
      '.env',
      '.env.local',
      'app/.ENV',
      '.envrc',
      '.netrc',
      'deploy/id_ecdsa',
      'ID_RSA',
      'id_ed25519.pub',
      'id_dsa',
      'store.jks',
      'release.keystore',
      'tls/server.PEM',
    ];
    const harmless = [
      'src/environment.ts',
      '.envoy.yaml',
      'id_card.svg',
      'tests/config/keys.test.ts',
      'docs/decisions/0003-dependencies-wait-seven-days.md',
    ];
    expect(secrets.filter((name) => !secretName.test(name))).toEqual([]);
    expect(harmless.filter((name) => secretName.test(name))).toEqual([]);
  });

  it('ignores editor folders', () => {
    const ignored = readFileSync('.gitignore', 'utf8').split('\n');
    expect(ignored).toEqual(expect.arrayContaining(['.vscode/', '.idea/']));
  });

  it('pins the package manager to a version and its checksum', () => {
    expect(manifest.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+\+sha512\.[0-9a-f]{128}$/);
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
    const notOfDocs = /^docs\/(?!decisions\/|found-bugs\.md$|demo\.png$)/;
    expect(tracked.filter((file) => notOfDocs.test(file))).toEqual([]);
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
    expect(Object.keys(manifest.dependencies ?? {})).toEqual([]);
  });

  it('runs the full check as the other scripts, one after another', () => {
    const parts = ['lint', 'format:check', 'typecheck', 'test', 'build', 'test:build', 'test:e2e'];
    const scripts = parts.map((name) => manifest.scripts[name]);
    // Last, the counts of tests that the pages print: held to what the runners list, not written.
    const counts = `${manifest.scripts['count-tests'] ?? ''} --check`;
    expect(manifest.scripts.check).toBe([...scripts, counts].join(' && '));
  });

  it('counts a folder of tests as run only when the script names that whole folder', () => {
    expect(runsFolder('vitest run tests/engine', 'engine')).toBe(true);
    expect(runsFolder('vitest run tests/engine tests/tools', 'engine')).toBe(true);
    expect(runsFolder('vitest run tests/engine-old', 'engine')).toBe(false);
    expect(runsFolder('vitest run tests/engine-old tests/tools', 'engine')).toBe(false);
    expect(runsFolder('vitest run tests/engineering', 'engine')).toBe(false);
    expect(runsFolder('vitest run tests/repo', 'rep')).toBe(false);
  });

  it('runs every folder of tests from the script it belongs to', () => {
    const files = readdirSync('tests', { recursive: true, encoding: 'utf8' });
    const folders = new Set(
      files.flatMap((file) => /^([^/\\]+)[/\\].*\.test\.ts$/.exec(file)?.[1] ?? []),
    );
    // The build tests need dist, and the live tests need the deployed site.
    const script = (folder: string): string =>
      folder === 'build' ? 'test:build' : folder === 'live' ? 'test:live' : 'test';
    const leftOut = [...folders].filter(
      (folder) => !runsFolder(manifest.scripts[script(folder)] ?? '', folder),
    );
    expect(leftOut).toEqual([]);
  });
});
