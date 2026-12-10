import { z } from 'zod';
import { SECURITY_EVENT_TYPES } from '../domain/security-events.js';
import type { EventConsumer } from './consumers.js';

const UserDeletedPayload = z.object({ userId: z.uuid() });

/**
 * Keeps each security event (#57) in the log of the person it concerns, and deletes a deleted
 * account's log (§13).
 */
export const securityEventsConsumer: EventConsumer = {
  name: 'security-events',
  types: [...SECURITY_EVENT_TYPES, 'user.deleted'],
  handle: async (event, services) => {
    if (event.type === 'user.deleted') {
      const { userId } = UserDeletedPayload.parse(event.payload);
      await services.securityEvents.forgetUser(userId);
      return;
    }
    await services.securityEvents.record(event);
  },
};
