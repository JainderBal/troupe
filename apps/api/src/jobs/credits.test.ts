import { describe, expect, it, vi } from 'vitest';
import type { NumberedEvent } from '../domain/events.js';
import type { CreditService } from '../services/credits.js';
import { stubJobServices } from '../testing/jobs.js';
import { creditsConsumer } from './credits.js';
import { EVENT_CONSUMERS, jobsWith } from './index.js';

const USER = '00000000-0000-7000-8000-000000000002';

function services() {
  const forgetUser = vi.fn(() => Promise.resolve(2));
  const credits = { forgetUser } as unknown as CreditService;
  return { forgetUser, services: stubJobServices({ credits }) };
}

describe('creditsConsumer', () => {
  it('deletes the credits of a deleted account', async () => {
    const { forgetUser, services: jobServices } = services();
    const event = {
      type: 'user.deleted',
      projectId: null,
      payload: { userId: USER },
    } as unknown as NumberedEvent;

    await creditsConsumer.handle(event, jobServices);

    expect(forgetUser).toHaveBeenCalledWith(USER);
  });

  it('refuses an event without the person it is about: a bug, retried and then failed', async () => {
    const { forgetUser, services: jobServices } = services();
    const event = { type: 'user.deleted', projectId: null, payload: {} } as NumberedEvent;

    await expect(creditsConsumer.handle(event, jobServices)).rejects.toThrow();
    expect(forgetUser).not.toHaveBeenCalled();
  });

  it('runs on its own queue, among the consumers', () => {
    expect(creditsConsumer.types).toEqual(['user.deleted']);
    expect(EVENT_CONSUMERS).toContain(creditsConsumer);
    expect(jobsWith(EVENT_CONSUMERS).map(({ name }) => name)).toContain('events.credits');
  });
});
