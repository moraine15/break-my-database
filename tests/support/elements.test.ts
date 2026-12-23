import { describe, expect, it } from 'vitest';
import { elements } from './elements';

describe('the elements of a page', () => {
  it('are found with their parents and their children', () => {
    const [figure, image, words, link] = elements(
      '<!doctype html><figure class="a > b"><img src="/a.webp"><p>One <a href="/">two</a></p><svg/></figure>',
    );
    expect(figure?.attributes).toBe(' class="a > b"');
    expect(figure?.children.map(({ name }) => name)).toEqual(['img', 'p', 'svg']);
    expect(image?.parent).toBe(figure);
    expect(link?.parent).toBe(words);
  });

  it('are refused where one is left open or closed twice', () => {
    expect(() => elements('<ul><li>One</ul>')).toThrow('</ul> closes <li>');
    expect(() => elements('<p>One')).toThrow('<p> is not closed');
    expect(() => elements('</p>')).toThrow('</p> closes <nothing>');
  });
});
