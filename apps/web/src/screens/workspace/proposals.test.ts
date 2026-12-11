import { describe, expect, it } from 'vitest';
import { titleFrom } from './proposals';

describe('titleFrom', () => {
  it('takes the first line, without markdown marks', () => {
    expect(titleFrom('\n## **Book** the `permit`\nbefore Friday')).toBe('Book the permit');
    expect(titleFrom('- cut the trailer')).toBe('cut the trailer');
  });

  it('keeps a title within 200 characters', () => {
    const title = titleFrom('a'.repeat(250));
    expect(title).toHaveLength(198);
    expect(title.endsWith('…')).toBe(true);
  });
});
