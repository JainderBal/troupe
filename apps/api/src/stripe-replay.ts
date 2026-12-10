import { parseArgs } from 'node:util';
import { createContainer, loadConfigOrExit } from './container.js';
import { STRIPE_ACCOUNT_ID, STRIPE_EVENT_ID } from './domain/stripe-events.js';

/**
 * Runs a Stripe event's handlers again (#36), for an operator: `pnpm stripe:replay <evt_…>
 * [--account acct_…]` in a checkout, or `node dist/stripe-replay.js …` on a host. An event Troupe
 * doesn't have is read back from Stripe first, from the platform or from the connected account
 * given. Exits 0 once the event is processed or ignored; 1 when a handler fails (the event then
 * shows the error) or the event can't be found.
 */
const USAGE = 'Usage: pnpm stripe:replay <evt_…> [--account acct_…]';

function exitWith(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readArguments(): { readonly eventId: string; readonly account: string | null } {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: { account: { type: 'string' } },
    });
    const [eventId, ...rest] = positionals;
    if (eventId === undefined || rest.length > 0 || !STRIPE_EVENT_ID.test(eventId)) {
      exitWith(USAGE);
    }
    const account = values.account ?? null;
    if (account !== null && !STRIPE_ACCOUNT_ID.test(account)) {
      exitWith(`--account takes a connected account's id, acct_….\n${USAGE}`);
    }
    return { eventId, account };
  } catch (error) {
    exitWith(`${message(error)}\n${USAGE}`);
  }
}

const { eventId, account } = readArguments();
const config = loadConfigOrExit();
if (config.data.driver !== 'postgres') {
  exitWith("DATA_DRIVER is memory, so events live in the API's own memory. Set DATABASE_URL.");
}

const container = createContainer(config, { role: 'script' });
let exitCode = 0;
try {
  // Starts the job queue, so handlers can enqueue; a script runs no jobs.
  await container.start();
  const event = await container.stripeEvents.replay(eventId, account);
  process.stdout.write(
    `${event.id} (${event.type}) is ${event.status} after ${event.attempts} attempts.\n`,
  );
} catch (error) {
  exitCode = 1;
  process.stderr.write(`Replaying ${eventId} failed: ${message(error)}\n`);
} finally {
  await container.close();
}
process.exit(exitCode);
