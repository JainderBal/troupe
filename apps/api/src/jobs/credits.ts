import { z } from 'zod';
import type { EventConsumer } from './consumers.js';

const UserDeletedPayload = z.object({ userId: z.uuid() });

/** Deletes a deleted account's credits (#101), as everything else of theirs goes (§13). */
export const creditsConsumer: EventConsumer = {
  name: 'credits',
  types: ['user.deleted'],
  handle: async (event, services) => {
    const { userId } = UserDeletedPayload.parse(event.payload);
    await services.credits.forgetUser(userId);
  },
};
