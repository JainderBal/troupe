import { z } from 'zod';
import type { EventConsumer } from './consumers.js';

const LeftPayload = z.object({ userId: z.uuid() });
const UserDeletedPayload = z.object({ userId: z.uuid() });

/**
 * Ends agent tokens (#26) with the access they were made for: a member who leaves a project, or
 * is removed, loses the tokens limited to it, and a deleted account loses all of them.
 */
export const agentTokensConsumer: EventConsumer = {
  name: 'agent-tokens',
  types: ['member.left', 'user.deleted'],
  handle: async (event, services) => {
    const { userId } = (event.type === 'member.left' ? LeftPayload : UserDeletedPayload).parse(
      event.payload,
    );
    if (event.type === 'user.deleted') {
      await services.agentTokens.forgetUser(userId);
    } else if (event.projectId !== null) {
      await services.agentTokens.revokeForLeaver(event.projectId, userId);
    }
  },
};
