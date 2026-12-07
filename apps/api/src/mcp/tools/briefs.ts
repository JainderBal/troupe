import { z } from 'zod';
import {
  type Brief,
  type BriefList,
  type BriefPerson,
  type BriefTask,
  DUE_SOON_DAYS,
} from '../../domain/briefs.js';
import { defineTool, type AgentTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';

function person(who: BriefPerson | null) {
  return who === null ? null : { id: who.userId, name: untrusted(who.name) };
}

function task({ taskId, ref, title, assignee, dueDate }: BriefTask) {
  return { id: taskId, ref, title: untrusted(title), assignee: person(assignee), dueDate };
}

function list<T, U>({ items, total }: BriefList<T>, show: (item: T) => U) {
  return { items: items.map(show), total };
}

/**
 * A brief as tools show it: its facts as Troupe gathered them, people's words marked. The summary
 * is marked too, as a model may have written it from those words.
 */
function briefOutput(brief: Brief) {
  const { facts } = brief;
  return {
    id: brief.id,
    kind: brief.kind,
    day: brief.day,
    since: brief.since.toISOString(),
    createdAt: brief.createdAt.toISOString(),
    summary: untrusted(brief.summary),
    writer: brief.writer,
    done: list(facts.done, task),
    inProgress: list(facts.inProgress, task),
    blocked: list(facts.blocked, (item) => ({ ...task(item), reason: untrusted(item.reason) })),
    inReview: list(facts.inReview, task),
    overdue: list(facts.overdue, task),
    dueSoon: list(facts.dueSoon, task),
    proposals: list(facts.proposals, ({ proposalId, title, proposedBy }) => ({
      id: proposalId,
      title: untrusted(title),
      proposedBy: person(proposedBy),
    })),
    terms:
      facts.terms === null
        ? null
        : { version: facts.terms.version, waitingOn: facts.terms.waitingOn.map(person) },
  };
}

/** The project agent's briefs (#31), for the person's own Claude Code. */
export function briefTools({ briefs }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'get_latest_brief',
      title: "Read the project's latest brief",
      description:
        "The project's latest brief from Troupe: what was finished since the brief before it, " +
        'what is in progress, blocked (and why) or waiting for review, what is overdue or due in ' +
        `the next ${String(DUE_SOON_DAYS)} days, and the proposed tasks and terms waiting on ` +
        'someone. Each list gives its first items and its total. A brief goes out each morning, ' +
        "and owners can ask for one in the web app. `brief` is null before the project's first.",
      input: z
        .object({ projectId: z.uuid().describe('The project, by its id from list_projects.') })
        .strict(),
      readOnly: true,
      async run({ actor }, { projectId }) {
        const brief = await briefs.latest(actor, projectId);
        return { brief: brief === null ? null : briefOutput(brief) };
      },
    }),
  ];
}
