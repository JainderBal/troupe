import { describe, expect, it } from 'vitest';
import { checkWebUrl, hostOf, MAX_URL_LENGTH } from './urls.js';

describe('checkWebUrl', () => {
  it.each([
    ['https://Example.com', 'https://example.com/'],
    ['  https://example.com/book?when=may#form ', 'https://example.com/book?when=may#form'],
    ['https://shop.example.co.uk./gear', 'https://shop.example.co.uk./gear'],
  ])('takes %j as %j', (value, url) => {
    expect(checkWebUrl(value)).toEqual({ url });
  });

  it.each([
    [`https://example.com/${'a'.repeat(MAX_URL_LENGTH)}`, 'url_too_long'],
    ['example.com', 'url_invalid'],
    ['https://', 'url_invalid'],
    ['http://example.com', 'url_not_https'],
    ['javascript:alert(1)', 'url_not_https'],
    ['data:text/html,hi', 'url_not_https'],
    ['https://ada:secret@example.com', 'url_invalid'],
    ['https://localhost/admin', 'url_invalid'],
    ['https://10.0.0.1/admin', 'url_invalid'],
    ['https://[::1]/admin', 'url_invalid'],
  ])('refuses %j (%s)', (value, code) => {
    expect(checkWebUrl(value)).toMatchObject({ code });
  });

  it('holds a link to the limit its caller sets', () => {
    const value = `https://example.com/${'a'.repeat(MAX_URL_LENGTH)}`;
    expect(checkWebUrl(value, value.length)).toEqual({ url: value });
    expect(checkWebUrl(value, value.length - 1)).toEqual({
      code: 'url_too_long',
      message: `A link has at most ${value.length - 1} characters.`,
    });
  });
});

describe('hostOf', () => {
  it('drops the trailing dot of a fully qualified name', () => {
    expect(hostOf(new URL('https://example.com./a'))).toBe('example.com');
    expect(hostOf(new URL('https://example.com/a'))).toBe('example.com');
  });
});
