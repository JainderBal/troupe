import { Forbidden } from './errors.js';
import { parseNoteBody } from './notes.js';
import type { ActorChannel } from './users.js';

/**
 * Notes on applicants (#96): what an owner, or their own Claude Code, makes of an application
 * while the owners pick the team, such as how the answers read or what to look for in the video.
 * Only the project's owners read them, and its applicant never does, even should they become an
 * owner later. Like a task's notes, a note is kept as written: added, never edited.
 */
export const MAX_APPLICANT_NOTE_LENGTH = 4_000;

export interface ApplicantNote {
  readonly id: string;
  readonly projectId: string;
  readonly applicationId: string;
  readonly authorId: string;
  /** Markdown. */
  readonly body: string;
  /** How it was written: in the web app, or by the author's own Claude Code. */
  readonly via: ActorChannel;
  readonly createdAt: Date;
}

/**
 * Checks a note's words: Markdown, cleaned with its line breaks kept, never empty.
 *
 * @throws Validation `note_invalid` (`body_empty`, `body_too_long`)
 */
export function parseApplicantNoteBody(input: string): string {
  return parseNoteBody(input, MAX_APPLICANT_NOTE_LENGTH);
}

/** An owner reading or writing the notes on their own application: those are the others'. */
export function ownApplication(): Forbidden {
  return new Forbidden(
    'own_application',
    'Notes on your own application are for the other owners to read and write.',
  );
}
