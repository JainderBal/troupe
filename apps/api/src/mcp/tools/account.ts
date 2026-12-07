import { z } from 'zod';
import { defineTool, type AgentTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';

/** Who the agent acts as: the person, the channel, and the token with its reach. */
export function accountTools({ profiles, agentTokens }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'whoami',
      title: 'Who am I in Troupe',
      description:
        'Says whom you act as in Troupe: the person whose agent token this is, the token, and the ' +
        'one project it is limited to, if any. Call it first to check the connection. Everything ' +
        'you do through these tools shows in Troupe as done by this person through Claude Code.',
      input: z.object({}).strict(),
      readOnly: true,
      async run({ actor, tokenId }) {
        const [{ user }, { token, project }] = await Promise.all([
          profiles.me(actor),
          agentTokens.current(actor, tokenId),
        ]);
        return {
          person: { id: user.id, handle: user.handle, displayName: untrusted(user.displayName) },
          via: actor.via,
          token: {
            id: token.id,
            name: untrusted(token.name),
            project: project === null ? null : { id: project.id, title: untrusted(project.title) },
            expiresAt: token.expiresAt?.toISOString() ?? null,
          },
        };
      },
    }),
  ];
}
