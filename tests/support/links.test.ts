import { describe, expect, it } from 'vitest';
import { recordedRun } from '../../src/build/recorded-run.ts';
import { encodeRunLink } from '../../src/engine/record/link.ts';
import { brokenLinks, linksOf } from './links';

describe('linksOf', () => {
  it('reads every address of a page, each of a set of sources too', () => {
    expect(
      linksOf(
        '<a title="a > b" href="/x?a=1&amp;b=2">/not-this</a><img src="/a.webp" srcset="/a.webp 800w, /b.webp 1600w"><p data-href="/nor-this">',
      ),
    ).toEqual(['/x?a=1&b=2', '/a.webp', '/a.webp', '/b.webp']);
  });
});

describe('brokenLinks', () => {
  const { description, events, fingerprint } = recordedRun();
  const run = encodeRunLink({ description, events, fingerprint });
  const broken = (...links: string[]): string[] =>
    brokenLinks(
      [
        { file: 'index.html', address: '/', html: links.map((to) => `<a href="${to}">`).join('') },
        { file: 'lab.html', address: '/lab', html: '<h2 id="trace">' },
      ],
      (path) => ['/lab.html', '/favicon.svg'].includes(path),
      'https://example.com',
    ).map((line) => line.replace('index.html: ', ''));

  it('lets through what leads somewhere, and what leads to another site', () => {
    expect(
      broken(
        '/',
        '/lab',
        '/lab#trace',
        `/lab#r=${run}`,
        '/favicon.svg',
        'https://example.com/lab',
        'https://other.example/nowhere#x',
        'mailto:a@b.c',
      ),
    ).toEqual([]);
  });

  it('names every link that leads nowhere', () => {
    const wrong = [
      '/labs',
      '/lab/',
      '/lab.html',
      '/lab#traces',
      '#trace',
      `/lab#r=${run.slice(2)}`,
      '/favicon.svg#x',
      '/favicon.png',
      'https://example.com/labs',
    ];
    expect(broken(...wrong)).toEqual(wrong);
  });
});
