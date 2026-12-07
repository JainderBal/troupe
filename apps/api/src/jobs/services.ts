import type { MaintenanceService } from '../services/maintenance.js';

/** The services job handlers may call. The composition root builds them. */
export interface JobServices {
  readonly maintenance: MaintenanceService;
}
