import type { EventConsumer } from './consumers.js';

/**
 * Records every project event in its project's activity feed (#18), keeping the event's audience,
 * so the feed shows each entry only to the people the event was for.
 */
export const activityConsumer: EventConsumer = {
  name: 'activity',
  types: '*',
  handle: async (event, services) => {
    await services.activity.record(event);
  },
};
