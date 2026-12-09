import { describe, expect, it } from 'vitest';
import { MAX_NOTE_LENGTH, parseNoteBody } from './notes.js';

describe('parseNoteBody', () => {
  it('keeps Markdown with its line breaks, cleaned', () => {
    expect(parseNoteBody('  Exported at 4K, 24 fps.\r\n\n- LUT: `grades/spring.cube`  ')).toBe(
      'Exported at 4K, 24 fps.\n\n- LUT: `grades/spring.cube`',
    );
    expect(parseNoteBody('x'.repeat(MAX_NOTE_LENGTH))).toHaveLength(MAX_NOTE_LENGTH);
  });

  it('refuses an empty note, and one too long', () => {
    expect(() => parseNoteBody(' \n ')).toThrow(
      expect.objectContaining({
        code: 'note_invalid',
        fieldErrors: [expect.objectContaining({ path: 'body', code: 'body_empty' })],
      }) as Error,
    );
    expect(() => parseNoteBody('x'.repeat(MAX_NOTE_LENGTH + 1))).toThrow(
      expect.objectContaining({
        fieldErrors: [expect.objectContaining({ code: 'body_too_long' })],
      }) as Error,
    );
  });
});
