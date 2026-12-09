import { type BriefFacts, templateSummary } from '../domain/briefs.js';
import type { BriefDraft, BriefWriter } from '../ports/brief-writer.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';

/**
 * A brief writer for tests. It keeps the facts it is given, and whether a unit of work was open
 * then, and words them with the template unless `answer` says otherwise: a model's draft, or a
 * failure.
 */
export class FakeBriefWriter implements BriefWriter {
  readonly given: BriefFacts[] = [];
  readonly insideUnit: boolean[] = [];
  answer: ((facts: BriefFacts) => Promise<BriefDraft>) | null = null;
  readonly #unitOfWork: UnitOfWork;

  constructor(unitOfWork: UnitOfWork) {
    this.#unitOfWork = unitOfWork;
  }

  write(facts: BriefFacts): Promise<BriefDraft> {
    this.given.push(facts);
    this.insideUnit.push(this.#unitOfWork.isActive());
    if (this.answer !== null) return this.answer(facts);
    return Promise.resolve({ summary: templateSummary(facts), writer: 'template', model: null });
  }
}
