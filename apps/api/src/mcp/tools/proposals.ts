import { z } from 'zod';
import { MAX_PROPOSALS_AT_ONCE, MAX_SOURCE_MESSAGES } from '../../domain/task-proposals.js';
import {
  MAX_TASK_DESCRIPTION_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  TASK_KINDS,
} from '../../domain/tasks.js';
import type { Actor } from '../../domain/users.js';
import type { ProposalView } from '../../services/task-proposals.js';
import { defineTool, type AgentTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';
import { taskSummary } from './tasks.js';

/** A proposal as tools show it, with the open tasks it may repeat. */
function proposalSummary({ proposal, duplicates }: ProposalView, actor: Actor) {
  return {
    id: proposal.id,
    status: proposal.status,
    title: untrusted(proposal.title),
    description: untrusted(proposal.description),
    kind: proposal.kind,
    suggestedAssigneeId: proposal.suggestedAssigneeId,
    dueDate: proposal.dueDate,
    sourceMessageIds: [...proposal.sourceMessageIds],
    duplicates: duplicates.map((task) => taskSummary(task, actor)),
  };
}

/** Tasks from the chat (#29): the person's Claude Code proposes, a member decides. */
export function proposalTools({ taskProposals }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'propose_tasks',
      title: 'Propose tasks',
      description:
        "Proposes tasks for the project's board, such as work the team agreed on in the chat: " +
        `from 1 to ${String(MAX_PROPOSALS_AT_ONCE)} at once, all or none. They are not on the ` +
        'board yet: a member accepts each one in Troupe, maybe changed, or rejects it. Name the ' +
        'messages each comes from, so whoever decides sees why. Each comes back with the open ' +
        'tasks of the same title (`duplicates`): if one is the same work, tell the person ' +
        'instead of proposing it again.',
      input: z
        .object({
          projectId: z.uuid().describe('The project, by its id from list_projects.'),
          proposals: z
            .array(
              z
                .object({
                  title: z
                    .string()
                    .min(1)
                    .describe(
                      `What to do, on one line, at most ${String(MAX_TASK_TITLE_LENGTH)} characters.`,
                    ),
                  description: z
                    .string()
                    .optional()
                    .describe(
                      `Markdown, at most ${String(MAX_TASK_DESCRIPTION_LENGTH)} characters: what ` +
                        'the work is, and what done looks like.',
                    ),
                  kind: z
                    .enum(TASK_KINDS)
                    .optional()
                    .describe(
                      '`work` makes what was agreed; `ops` is an errand, such as booking a ' +
                        'venue. `work` when left out.',
                    ),
                  suggestedAssigneeId: z
                    .uuid()
                    .optional()
                    .describe('The member who could do it, by their id from get_project_context.'),
                  dueDate: z
                    .string()
                    .optional()
                    .describe("YYYY-MM-DD, in the project's time zone."),
                  sourceMessageIds: z
                    .array(z.uuid())
                    .max(MAX_SOURCE_MESSAGES)
                    .optional()
                    .describe(
                      "The messages it comes from, by their ids, in the project's channel or a " +
                        "task's thread: a lane's are private, so they cannot be named.",
                    ),
                })
                .strict(),
            )
            .min(1)
            .max(MAX_PROPOSALS_AT_ONCE)
            .describe('The tasks, in the order to show them.'),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, { projectId, proposals }) {
        const views = await taskProposals.propose(actor, projectId, proposals);
        return { proposals: views.map((view) => proposalSummary(view, actor)) };
      },
    }),
  ];
}
