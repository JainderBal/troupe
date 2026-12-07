import { describe, expect, it } from 'vitest';
import { briefFacts, templateSummary } from '../domain/briefs.js';
import { TemplateBriefWriter } from './template-brief-writer.js';

describe('TemplateBriefWriter', () => {
  it("words the facts with the template's summary, with no model", async () => {
    const facts = briefFacts({
      day: '2026-02-10',
      since: new Date('2026-02-09T08:00:00.000Z'),
      tasks: [],
      people: new Map(),
      proposals: [],
      pendingProposals: 2,
      terms: null,
      memberIds: [],
    });
    expect(await new TemplateBriefWriter().write(facts)).toEqual({
      summary: templateSummary(facts),
      writer: 'template',
      model: null,
    });
    expect(templateSummary(facts)).toContain('2 proposed tasks wait for a decision.');
  });
});
