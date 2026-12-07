import type { ActivityService } from '../services/activity.js';
import type { AssetService } from '../services/assets.js';
import type { EmailService } from '../services/email/email-service.js';
import type { EventConsumption } from '../services/events.js';
import type { InvitationService } from '../services/invitations.js';
import type { MaintenanceService } from '../services/maintenance.js';
import type { MembershipService } from '../services/memberships.js';

/** The services job handlers may call. The composition root builds them. */
export interface JobServices {
  readonly maintenance: MaintenanceService;
  readonly events: EventConsumption;
  readonly email: EmailService;
  readonly memberships: MembershipService;
  readonly invitations: InvitationService;
  readonly activity: ActivityService;
  readonly assets: AssetService;
}
