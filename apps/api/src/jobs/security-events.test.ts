import { describe, expect, it, vi } from 'vitest';
import type { NumberedEvent } from '../domain/events.js';
import { SECURITY_EVENT_TYPES } from '../domain/security-events.js';
import type { SecurityEventService } from '../services/security-events.js';
import { stubJobServices } from '../testing/jobs.js';
import { EVENT_CONSUMERS, jobsWith } from './index.js';
import { securityEventsConsumer } from './security-events.js';

const USER = '00000000-0000-7000-8000-000000000002';

function services() {
  const record = vi.fn(() => Promise.resolve('recorded'));
  const forgetUser = vi.fn(() => Promise.resolve(2));
  const securityEvents = { record, forgetUser } as unknown as SecurityEventService;
  return { record, forgetUser, services: stubJobServices({ securityEvents }) };
}

describe('securityEventsConsumer', () => {
  it("keeps each security event in its person's log", async () => {
    const { record, forgetUser, services: jobServices } = services();
    const event = {
      type: 'agent_token.first_used',
      projectId: null,
      payload: { tokenId: USER },
    } as unknown as NumberedEvent;

    await securityEventsConsumer.handle(event, jobServices);

    expect(record).toHaveBeenCalledWith(event);
    expect(forgetUser).not.toHaveBeenCalled();
  });

  it('deletes the log of a deleted account, and refuses that event without its person', async () => {
    const { record, forgetUser, services: jobServices } = services();
    const deleted = (payload: object) =>
      ({ type: 'user.deleted', projectId: null, payload }) as unknown as NumberedEvent;

    await securityEventsConsumer.handle(deleted({ userId: USER }), jobServices);
    expect(forgetUser).toHaveBeenCalledWith(USER);

    // A bug, retried and then failed.
    await expect(securityEventsConsumer.handle(deleted({}), jobServices)).rejects.toThrow();
    expect(forgetUser).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
  });

  it('runs on its own queue, among the consumers, for the security events only', () => {
    expect(securityEventsConsumer.types).toEqual([...SECURITY_EVENT_TYPES, 'user.deleted']);
    expect(EVENT_CONSUMERS).toContain(securityEventsConsumer);
    expect(jobsWith(EVENT_CONSUMERS).map(({ name }) => name)).toContain('events.security-events');
  });
});
