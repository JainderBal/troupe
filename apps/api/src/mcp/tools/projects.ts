import { z } from 'zod';
import { PROJECT_STATUSES } from '../../domain/projects.js';
import type { Actor } from '../../domain/users.js';
import type { ProjectContext } from '../../services/project-context.js';
import type { ProjectView } from '../../services/projects.js';
import { defineTool, type AgentTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';
import { pageInput } from './paging.js';
import { deliverableSummary, personSummary, taskSummary } from './tasks.js';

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
    cancelledAt: project.cancelledAt?.toISOString() ?? null,
    createdAt: project.createdAt.toISOString(),
  };
}

/**
 * A project at a glance, as tools show it. Of the agreement, what the work needs: its dates and
 * deliverables. How the money is split stays in the web app.
 */
function contextOutput(context: ProjectContext, actor: Actor) {
  const { project, role, members, agreement, board, due } = context;
  return {
    project: {
      id: project.id,
      title: untrusted(project.title),
      plan: untrusted(project.plan),
      status: project.status,
      timezone: project.timezone,
      activatedAt: project.activatedAt?.toISOString() ?? null,
      completedAt: project.completedAt?.toISOString() ?? null,
      cancelledAt: project.cancelledAt?.toISOString() ?? null,
    },
    role,
    members: members.map(({ membership, user }) => ({
      ...personSummary(user),
      role: membership.role,
      you: user.id === actor.userId,
    })),
    agreement:
      agreement === null
        ? null
        : {
            version: agreement.version,
            effectiveFrom: agreement.effectiveFrom.toISOString(),
            startDate: agreement.startDate,
            endDate: agreement.endDate,
            notes: untrusted(agreement.notes),
            deliverables: agreement.deliverables.map(deliverableSummary),
          },
    board: board === null ? null : { ...board },
    due: due.map((task) => taskSummary(task, actor)),
  };
}

export function projectTools({ projects, projectContext }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'list_projects',
      title: 'List my projects',
      description:
        'Lists the Troupe projects the person is in, newest first, with their role (owner, ' +
        "member, or joining while they agree the terms) and each project's state: forming " +
        '(agreeing on terms), active (the work is on), done, or cancelled (a funded project that ' +
        'did not ship, whose backers are refunded). A token limited to one project ' +
        'sees only that one. Use the ids with the other tools. When `nextCursor` is not null, ' +
        'pass it as `cursor` for the next page.',
      input: z
        .object({
          status: z.enum(PROJECT_STATUSES).optional().describe('Only projects in this state.'),
          ...pageInput,
        })
        .strict(),
      readOnly: true,
      async run({ actor }, input) {
        const page = await projects.list(actor, input);
        return { items: page.items.map(projectSummary), nextCursor: page.nextCursor };
      },
    }),
    defineTool({
      name: 'get_project_context',
      title: 'Read a project at a glance',
      description:
        'Everything to find your way in a project, in one call: its title, plan and state, the ' +
        "person's role, the members (with the handles to mention them by), the agreed terms' " +
        'dates and deliverables (who delivers what, by when), how many tasks each column of the ' +
        'board holds, and the open tasks due soonest. Read it before working in a project. ' +
        'Someone still joining gets no plan, board or tasks (they are null or empty) until the ' +
        'terms that name them are agreed.',
      input: z
        .object({ projectId: z.uuid().describe('The project, by its id from list_projects.') })
        .strict(),
      readOnly: true,
      async run({ actor }, { projectId }) {
        return contextOutput(await projectContext.context(actor, projectId), actor);
      },
    }),
  ];
}
