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
