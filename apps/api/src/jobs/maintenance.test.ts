import { describe, expect, it, vi } from 'vitest';
import type { EmailService } from '../services/email/email-service.js';
import type { EventConsumption } from '../services/events.js';
import type { InvitationService } from '../services/invitations.js';
import type { MaintenanceService } from '../services/maintenance.js';
import type { MembershipService } from '../services/memberships.js';
import { purgeExpiredJob } from './maintenance.js';

describe('purgeExpiredJob', () => {
  it('runs every 10 minutes and purges through the maintenance service', async () => {
    const purgeExpired = vi.fn(() => Promise.resolve({ idempotencyKeys: 2, rateLimitWindows: 3 }));
    const maintenance = { purgeExpired } as unknown as MaintenanceService;
    const context = {
      id: 'j1',
      name: purgeExpiredJob.name,
      attempt: 1,
      signal: AbortSignal.abort(),
    };

    expect(purgeExpiredJob.cron).toBe('*/10 * * * *');
    await purgeExpiredJob.handle({}, context, {
      maintenance,
      events: {} as EventConsumption,
      email: {} as EmailService,
      memberships: {} as MembershipService,
      invitations: {} as InvitationService,
    });
    expect(purgeExpired).toHaveBeenCalledOnce();
  });
});
