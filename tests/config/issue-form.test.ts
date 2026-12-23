import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const directory = '.github/ISSUE_TEMPLATE';
const file = `${directory}/violation.yml`;

/** The form as read from its file; the parts the tests look at are read with regular expressions. */
function form(): string {
  return readFileSync(file, 'utf8');
}

/** The lines of the body's item whose `id:` is `id`, from its `- type:` line to the next item. */
function field(text: string, id: string): string {
  const items = text.split(/^ {2}- type: /m).slice(1);
  const found = items.find((item) => new RegExp(`^ {4}id: ${id}$`, 'm').test(item));
  expect(found, `a field with the id ${id}`).toBeDefined();
  return found ?? '';
}

describe('the issue form for a violation', () => {
  it('is the only issue template', () => {
    expect(readdirSync(directory)).toEqual(['violation.yml']);
  });

  it('has a name, a description and a title prefix', () => {
    const text = form();
    expect(text).toMatch(/^name: I found a violation with no planted bug$/m);
    expect(text).toMatch(/^description: \S.*$/m);
    expect(text).toMatch(/^title: 'Violation: '$/m);
    expect(text).toMatch(/^body:$/m);
  });

  it('asks for the run link in a required field named run, which the Lab fills in', () => {
    const run = field(form(), 'run');
    expect(run).toMatch(/^(input|textarea)$/m);
    expect(run).toMatch(/^ {6}label: Run link$/m);
    expect(run).toMatch(/^ {6}required: true$/m);
  });

  it('asks what the visitor did, and does not require it', () => {
    const did = field(form(), 'what-i-did');
    expect(did).toMatch(/^textarea$/m);
    expect(did).not.toMatch(/required: true/);
  });

  it('says what the link holds, and that it holds nothing about the visitor', () => {
    expect(form()).toMatch(/holds everything needed to replay the run and nothing about you/);
  });

  it('lays the failure to the database or to its checks', () => {
    expect(form()).toContain('a real bug, in the database or in its checks.');
  });

  it('uses the same name for the form that the Lab links to', () => {
    const lab = readFileSync('src/lab/controls.ts', 'utf8');
    expect(lab).toContain('issues/new?template=violation.yml');
    expect(lab).toContain('&run=');
  });

  it('has no other field than the two that are asked for', () => {
    const ids = [...form().matchAll(/^ {4}id: (\S+)$/gm)].map((match) => match[1]);
    expect(ids).toEqual(['run', 'what-i-did']);
  });
});
