import { describe, expect, it } from 'vitest';
import {
  MAX_APPLICANT_NOTE_LENGTH,
  ownApplication,
  parseApplicantNoteBody,
} from './applicant-notes.js';
import { Forbidden } from './errors.js';

describe('parseApplicantNoteBody', () => {
  it('keeps Markdown with its line breaks, cleaned, up to 4,000 characters', () => {
    expect(parseApplicantNoteBody('  Strong reel.\r\n\n- Ask about **colour** work  ')).toBe(
      'Strong reel.\n\n- Ask about **colour** work',
    );
    expect(parseApplicantNoteBody('x'.repeat(MAX_APPLICANT_NOTE_LENGTH))).toHaveLength(4_000);
  });

  it('refuses an empty note, and one over 4,000 characters', () => {
    expect(() => parseApplicantNoteBody(' \n ')).toThrow(
      expect.objectContaining({
        code: 'note_invalid',
        fieldErrors: [expect.objectContaining({ path: 'body', code: 'body_empty' })],
      }) as Error,
    );
    expect(() => parseApplicantNoteBody('x'.repeat(MAX_APPLICANT_NOTE_LENGTH + 1))).toThrow(
      expect.objectContaining({
        message: 'A note has at most 4000 characters.',
        fieldErrors: [expect.objectContaining({ code: 'body_too_long' })],
      }) as Error,
    );
  });
});

describe('ownApplication', () => {
  it('is a 403 that says whose notes they are', () => {
    const error = ownApplication();
    expect(error).toBeInstanceOf(Forbidden);
    expect(error).toMatchObject({ code: 'own_application' });
  });
});
