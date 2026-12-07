import { type Config, loadConfig } from '../config/env.js';

/**
 * A valid configuration for tests, built through the real loader so it can never drift from the
 * schema: NODE_ENV=test, memory data, dev auth, silent logs. Pass variables to change it.
 */
export function testConfig(env: Readonly<Record<string, string>> = {}): Config {
  return loadConfig({ NODE_ENV: 'test', ...env });
}
