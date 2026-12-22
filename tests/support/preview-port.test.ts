import { describe, expect, it } from 'vitest';
import { previewPort } from './preview-port.ts';

describe('the port the browser tests serve the site on', () => {
  it('is 4322 when PREVIEW_PORT is not set', () => {
    expect(previewPort(undefined)).toBe(4322);
  });

  it.each([
    ['4330', 4330],
    ['1', 1],
    ['65535', 65_535],
  ])('is %s when PREVIEW_PORT says so', (value, port) => {
    expect(previewPort(value)).toBe(port);
  });

  // Number('') is 0 and Number('abc') is NaN: each would fail later, with a message about a server.
  it.each(['', ' ', 'abc', '0', '-1', '65536', '43.5', '4330x', '0x10ea'])(
    'stops with a plain message when PREVIEW_PORT is "%s"',
    (value) => {
      expect(() => previewPort(value)).toThrow(
        `PREVIEW_PORT is "${value}": it has to be a port number from 1 to 65535, or not set at all`,
      );
    },
  );
});
