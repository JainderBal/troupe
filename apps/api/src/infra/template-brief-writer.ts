import { type BriefFacts, templateSummary } from '../domain/briefs.js';
import type { BriefDraft, BriefWriter } from '../ports/brief-writer.js';

/** The default writer (#31): the template's summary, with no key and nothing outside Troupe. */
export class TemplateBriefWriter implements BriefWriter {
  write(facts: BriefFacts): Promise<BriefDraft> {
    return Promise.resolve({ summary: templateSummary(facts), writer: 'template', model: null });
  }
}
