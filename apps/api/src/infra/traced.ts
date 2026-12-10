import type { Telemetry } from '../ports/telemetry.js';

/**
 * Wraps an adapter to an outside service, whose methods all return promises, so that every call is
 * a client span named `<service>.<method>` (#59), such as `stripe.createTransfer`, failed when the
 * call rejects. Arguments and results are not recorded.
 */
export function traced<T extends object>(target: T, service: string, telemetry: Telemetry): T {
  return new Proxy(target, {
    get(object, property, receiver) {
      const value: unknown = Reflect.get(object, property, receiver);
      if (typeof value !== 'function' || typeof property !== 'string') return value;
      const method = value as (...args: unknown[]) => Promise<unknown>;
      return (...args: unknown[]) =>
        telemetry.span(
          `${service}.${property}`,
          { kind: 'client', attributes: { 'troupe.service': service } },
          // The adapter itself is `this`, so its private fields stay reachable.
          () => Reflect.apply(method, object, args),
        );
    },
  });
}
