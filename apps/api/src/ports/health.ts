/**
 * A readiness probe for one dependency, for example "the database answers `select 1`". Adapters
 * that need one register it in the composition root; `GET /readyz` runs them all.
 */
export interface HealthCheck {
  /** Short, public name such as `database`. Never include hosts or credentials. */
  readonly name: string;
  /** Resolves when the dependency is usable. Rejects, or is aborted through `signal`, otherwise. */
  check(signal: AbortSignal): Promise<void>;
}
