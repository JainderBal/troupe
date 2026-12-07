import { z } from 'zod';
import type { EventConsumer } from './consumers.js';

const UserDeletedPayload = z.object({ userId: z.uuid() });

/**
 * Ends a deleted user's memberships (#14), handing each project they were the last owner of to
 * the member who joined earliest.
 */
export const membershipsConsumer: EventConsumer = {
  name: 'memberships',
  types: ['user.deleted'],
  handle: async (event, services) => {
    const { userId } = UserDeletedPayload.parse(event.payload);
    await services.memberships.endForDeletedUser(userId);
  },
};
