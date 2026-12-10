import { describe, expect, it } from 'vitest';
import { inlineCode } from './inline-code';

describe('inlineCode', () => {
  it('finds nothing in a page that only links to its code', () => {
    const page =
      '<html><head><link rel="stylesheet" href="/a.css"><script type="module" src="/a.js"></script></head><body><p>on = off, style = plain</p></body></html>';
    expect(inlineCode(page)).toEqual([]);
  });

  it('does not count a structured-data block as code', () => {
    expect(inlineCode('<script type="application/ld+json">{"a":1}</script>')).toEqual([]);
  });

  it.each([
    ['a script with no source', '<script>alert(1)</script>', '<script>'],
    ['a script written in capitals', '<SCRIPT>alert(1)</SCRIPT>', '<SCRIPT>'],
    ['a script tag broken over lines', '<script\n  defer\n>x()</script>', '<script\n  defer\n>'],
    ['a style element', '<style media="print">p{}</style>', '<style media="print">'],
    ['a style element in capitals', '<STYLE>p{}</STYLE>', '<STYLE>'],
    ['a style attribute', '<p style="color:red">x</p>', '<p style="color:red">'],
    ['a style attribute in capitals', '<p STYLE = "color:red">x</p>', '<p STYLE = "color:red">'],
    ['an event handler', '<a href="/" onclick="go()">x</a>', '<a href="/" onclick="go()">'],
    ['an event handler in mixed case', '<a onClick="go()">x</a>', '<a onClick="go()">'],
    [
      'a script whose only source is a data attribute',
      '<script data-src="/a.js">go()</script>',
      '<script data-src="/a.js">',
    ],
    [
      'a handler after a value that holds a ">"',
      '<a title="a > b" onclick="go()">x</a>',
      '<a title="a > b" onclick="go()">',
    ],
    [
      'a handler with no space before it',
      '<a href="/"onclick="go()">x</a>',
      '<a href="/"onclick="go()">',
    ],
  ])('finds %s', (_name, page, found) => {
    expect(inlineCode(page)).toEqual([found]);
  });
});
