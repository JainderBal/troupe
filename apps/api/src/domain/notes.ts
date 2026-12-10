import { Validation } from './errors.js';
import { cleanText, textLength } from './text.js';
import type { ActorChannel } from './users.js';

/**
 * Notes (#29): what someone, or their Claude Code, wants the next person on a task to know: the
 * export settings used, where the raw footage is, what was tried. Pinned to the task, read by
 * every member and their agents, and kept as written: a note is added, never edited.
 */
export const MAX_NOTE_LENGTH = 10_000;

export interface Note {
  readonly id: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly authorId: string;
  /** Markdown. */
  readonly body: string;
  /** How it was written: in the web app, or by the author's own Claude Code. */
  readonly via: ActorChannel;
  readonly createdAt: Date;
}

/**
 * Checks a note's words: Markdown, cleaned with its line breaks kept, never empty, and at most
 * `maxLength` characters: a task's note's, unless a note on something else says otherwise.
 *
 * @throws Validation `note_invalid` (`body_empty`, `body_too_long`)
 */
export function parseNoteBody(input: string, maxLength = MAX_NOTE_LENGTH): string {
  const body = cleanText(input);
  if (body.length === 0) throw noteInvalid('body_empty', 'Write the note.');
  if (textLength(body) > maxLength) {
    throw noteInvalid('body_too_long', `A note has at most ${String(maxLength)} characters.`);
  }
  return body;
}

function noteInvalid(code: string, message: string): Validation {
  return new Validation('note_invalid', message, [{ path: 'body', code, message }]);
}
