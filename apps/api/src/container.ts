import { systemClock } from './infra/system-clock.js';
import { UuidV7Generator } from './infra/uuid-v7.js';
import type { Clock } from './ports/clock.js';
import type { IdGenerator } from './ports/ids.js';

/**
 * The composition root: the one place that picks concrete implementations (infra, memory or
 * Postgres repositories) and wires them into services, controllers and jobs. Everything else
 * receives its dependencies as arguments.
 */
export interface Container {
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

export interface ContainerOverrides {
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
}

export function createContainer(overrides: ContainerOverrides = {}): Container {
  return {
    clock: overrides.clock ?? systemClock,
    ids: overrides.ids ?? new UuidV7Generator(),
  };
}
