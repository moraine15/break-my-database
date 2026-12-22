import { describe, expect, it } from 'vitest';
import { rendered } from '../support/component.ts';

describe('the block of structured data', { timeout: 60_000 }, () => {
  it('cannot be ended by a word of the page, and reads back as it was', async () => {
    const data = { name: '</script><script>alert(1)</script>', note: 'a & b, “c”' };
    const html = await rendered('/src/components/StructuredData.astro', { data });
    const [, text = '', rest] =
      /^\s*<script type="application\/ld\+json">([^<]*)<\/script>([\s\S]*)$/.exec(html) ?? [];
    expect(JSON.parse(text)).toEqual(data);
    expect(rest?.trim()).toBe('');
  });
});
