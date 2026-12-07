import type { EmailService } from '../services/email/email-service.js';
import type { EventConsumption } from '../services/events.js';
import type { MaintenanceService } from '../services/maintenance.js';

/** The services job handlers may call. The composition root builds them. */
export interface JobServices {
  readonly maintenance: MaintenanceService;
  readonly events: EventConsumption;
  readonly email: EmailService;
}
