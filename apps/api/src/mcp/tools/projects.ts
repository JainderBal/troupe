import { z } from 'zod';
import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from '../../domain/pagination.js';
import { PROJECT_STATUSES } from '../../domain/projects.js';
import type { ProjectView } from '../../services/projects.js';
import { defineTool, type AgentTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';

/** A project as tools show it in lists: what it is called, its state, and the person's role. */
export function projectSummary({ project, role }: ProjectView) {
  return {
    id: project.id,
    title: untrusted(project.title),
    status: project.status,
    role,
    timezone: project.timezone,
    activatedAt: project.activatedAt?.toISOString() ?? null,
    completedAt: project.completedAt?.toISOString() ?? null,
    createdAt: project.createdAt.toISOString(),
  };
}

export function projectTools({ projects }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'list_projects',
      title: 'List my projects',
      description:
        'Lists the Troupe projects the person is in, newest first, with their role (owner or ' +
        "member) and each project's state: forming (agreeing on terms), active (the work is on) " +
        'or done. A token limited to one project sees only that one. Use the ids with the other ' +
        'tools. When `nextCursor` is not null, pass it as `cursor` for the next page.',
      input: z
        .object({
          status: z.enum(PROJECT_STATUSES).optional().describe('Only projects in this state.'),
          limit: z
            .number()
            .int()
            .min(1)
            .max(MAX_PAGE_LIMIT)
            .optional()
            .describe(`How many to return; ${String(DEFAULT_PAGE_LIMIT)} when left out.`),
          cursor: z
            .string()
            .min(1)
            .max(512)
            .optional()
            .describe('The `nextCursor` of the previous page.'),
        })
        .strict(),
      readOnly: true,
      async run({ actor }, input) {
        const page = await projects.list(actor, input);
        return { items: page.items.map(projectSummary), nextCursor: page.nextCursor };
      },
    }),
  ];
}
