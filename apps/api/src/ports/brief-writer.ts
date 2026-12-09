import type { BriefFacts, BriefWriterName } from '../domain/briefs.js';

/** A brief's summary in words, and who wrote it. */
export interface BriefDraft {
  /** One short paragraph, on one line, that the brief leads with. */
  readonly summary: string;
  readonly writer: BriefWriterName;
  /** The model that wrote it; null for the template. */
  readonly model: string | null;
}

/**
 * Puts a brief's facts into words (#31): the summary it leads with. A writer only words what the
 * facts say; the brief's lists always come from the facts themselves. It is called outside any
 * unit of work, because it may call a service outside Troupe, and gives up when `signal` aborts.
 */
export interface BriefWriter {
  write(facts: BriefFacts, signal: AbortSignal): Promise<BriefDraft>;
}

/** Why a writer gave no summary. */
export type BriefWriterFailure =
  /** The model's service could not be reached, or answered with an error. */
  | 'unavailable'
  /** The model declined to write it. */
  | 'refused'
  /** The model stopped before it finished. */
  | 'incomplete'
  /** The answer was not the summary asked for. */
  | 'invalid_output'
  /** The summary claimed something the facts do not say (see `checkSummary`). */
  | 'unchecked';

/**
 * A writer could not put the facts into words. The caller words them with the template instead.
 * The message names the reason, and the HTTP status or the check that failed, never the text.
 */
export class BriefWriterFailed extends Error {
  readonly reason: BriefWriterFailure;

  constructor(reason: BriefWriterFailure, detail?: string, options?: { cause?: unknown }) {
    super(detail === undefined ? reason : `${reason} (${detail})`, options);
    this.name = 'BriefWriterFailed';
    this.reason = reason;
  }
}
