import { describe, expect, it } from 'vitest';
import { cleanLine, cleanText, textLength } from './text.js';

describe('cleanLine', () => {
  it.each([
    ['  Summer \n collab ', 'Summer collab'],
    ['Summer\ncollab', 'Summer collab'],
    ['Summer\r\n\tcollab', 'Summer collab'],
    ['Sum\u0000mer​ collab‮', 'Summer collab'],
  ])('makes %j one line: %j', (value, expected) => {
    expect(cleanLine(value)).toBe(expected);
  });
});

describe('cleanText', () => {
  it('keeps line breaks and tabs, as \\n, and drops what never belongs in text', () => {
    expect(cleanText('  One\r\n\ttwo\u0007⁦  ')).toBe('One\n\ttwo');
  });

  it('normalizes to NFC', () => {
    expect(cleanText('Café')).toBe('Café');
  });
});

describe('textLength', () => {
  it('counts characters as people do', () => {
    expect(textLength('🎬 Café')).toBe(6);
  });
});
