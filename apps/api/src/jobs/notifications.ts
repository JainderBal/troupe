import { NOTIFYING_EVENT_TYPES } from '../domain/notifications.js';
import type { EventConsumer } from './consumers.js';

/**
 * Turns events into notifications (#25): invitations, suggestions, mentions, assignments and
 * terms waiting for someone. Each person it tells may see what it is about, whatever the event's
 * audience: an invitation's own invitee, the members a message mentions. It never takes
 * `notification.created`, which it records itself.
 */
export const notificationsConsumer: EventConsumer = {
  name: 'notifications',
  types: NOTIFYING_EVENT_TYPES,
  handle: async (event, services) => {
    await services.notifications.deliver(event);
  },
};
