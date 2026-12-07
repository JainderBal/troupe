import { describe, expect, it, vi } from 'vitest';
import type { NumberedEvent } from '../domain/events.js';
import type { EmailService } from '../services/email/email-service.js';
import type { EventConsumption } from '../services/events.js';
import type { InvitationService } from '../services/invitations.js';
import type { MaintenanceService } from '../services/maintenance.js';
import type { MembershipService } from '../services/memberships.js';
import { EVENT_CONSUMERS } from './index.js';
import { membershipsConsumer } from './memberships.js';

describe('membershipsConsumer', () => {
  const services = (endForDeletedUser: MembershipService['endForDeletedUser']) => ({
    maintenance: {} as MaintenanceService,
    events: {} as EventConsumption,
    email: {} as EmailService,
    memberships: { endForDeletedUser } as unknown as MembershipService,
    invitations: {} as InvitationService,
  });
  const userId = '00000000-0000-7000-8000-000000000042';
  const event = (payload: Record<string, unknown>) =>
    ({ type: 'user.deleted', payload }) as unknown as NumberedEvent;

  it('ends the memberships of a deleted user', async () => {
    const endForDeletedUser = vi.fn(() => Promise.resolve());
    await membershipsConsumer.handle(event({ userId }), services(endForDeletedUser));
    expect(endForDeletedUser).toHaveBeenCalledWith(userId);
    expect(membershipsConsumer.types).toEqual(['user.deleted']);
    expect(EVENT_CONSUMERS).toContain(membershipsConsumer);
  });

  it('fails on a payload without a user id, so the event is retried and noticed', async () => {
    const endForDeletedUser = vi.fn(() => Promise.resolve());
    await expect(
      membershipsConsumer.handle(event({}), services(endForDeletedUser)),
    ).rejects.toThrow();
    expect(endForDeletedUser).not.toHaveBeenCalled();
  });
});
