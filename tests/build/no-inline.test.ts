import { describe, expect, it } from 'vitest';
import { pages } from './pages';

describe('no inline code', () => {
  it.each(pages)('$file has no inline script, style or handler', ({ html }) => {
    const scripts = html.match(/<script\b[^>]*>/g) ?? [];
    const inline = scripts.filter(
      (tag) => !/\bsrc=/.test(tag) && !tag.includes('type="application/ld+json"'),
    );
    expect(inline).toEqual([]);
    expect(html).not.toMatch(/<style[\s>]/);
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toMatch(/\son[a-z]+="/);
  });
});
