import { z } from 'zod';
import type { Role } from '../../domain/roles.js';
import { defineTool, type AgentTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';

/** A role as tools show it: what its owners wrote comes marked, what it offers comes bare. */
function roleSummary(role: Role) {
  return {
    id: role.id,
    title: untrusted(role.title),
    description: untrusted(role.description),
    pay: role.pay,
    slots: role.slots,
    adultsOnly: role.adultsOnly,
    inPerson: role.inPerson,
    location: untrusted(role.location),
    questions: role.questions.map((question) => untrusted(question)),
    videoRequired: role.videoRequired,
    status: role.status,
  };
}

/** A project's open roles (#91), for members' Claude Code to read; owners write them on the web. */
export function roleTools({ roles }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'list_roles',
      title: "Read a project's roles",
      description:
        'The roles a project is casting, open and closed, in the order its owners put them: what ' +
        'each asks for, how many people it takes, what it offers each of them (a `share` of what ' +
        'the project makes in basis points, where 100 is 1%; a `fixed` amount in cents; or ' +
        '`credit` only), whether it is for adults only or in person, and what applicants answer. ' +
        "An offer is not anyone's pay until the terms say so. Owners change roles in the web app.",
      input: z
        .object({ projectId: z.uuid().describe('The project, by its id from list_projects.') })
        .strict(),
      readOnly: true,
      async run({ actor }, { projectId }) {
        return { items: (await roles.list(actor, projectId)).map(roleSummary) };
      },
    }),
  ];
}
