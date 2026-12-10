import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const directory = '.github/workflows';
const workflows = readdirSync(directory).map((name) => `${directory}/${name}`);

describe('CI workflows', () => {
  it('exist', () => {
    expect(workflows.length).toBeGreaterThan(0);
  });

  it.each(workflows)('%s pins every action and starts read-only', (file) => {
    const text = readFileSync(file, 'utf8');
    const used = [...text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((match) => match[1] ?? '');
    expect(used.length).toBeGreaterThan(0);
    for (const reference of used) {
      expect(reference, reference).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
    }
    expect(text).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(text).not.toMatch(/secrets\./);
    expect(text).not.toMatch(/pull_request_target/);
  });
});
