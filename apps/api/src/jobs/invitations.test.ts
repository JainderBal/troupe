import { describe, expect, it, vi } from 'vitest';
import type { InvitationService } from '../services/invitations.js';
import { stubJobServices } from '../testing/jobs.js';
import { expireInvitationsJob } from './invitations.js';

describe('expireInvitationsJob', () => {
  it('runs every 15 minutes and expires through the invitation service', async () => {
    const expireDue = vi.fn(() => Promise.resolve(2));
    const invitations = { expireDue } as unknown as InvitationService;
    const context = {
      id: 'j1',
      name: expireInvitationsJob.name,
      attempt: 1,
      signal: AbortSignal.abort(),
    };

    expect(expireInvitationsJob.name).toBe('invitations.expire');
    expect(expireInvitationsJob.cron).toBe('*/15 * * * *');
    await expireInvitationsJob.handle({}, context, stubJobServices({ invitations }));
    expect(expireDue).toHaveBeenCalledOnce();
  });
});
