import { parseArgs } from 'node:util';
import { createContainer, loadConfigOrExit } from './container.js';
import { isUuid } from './domain/ids.js';
import { statusReport } from './domain/system-status.js';

/**
 * The operator's commands (#59), with no HTTP route behind them: `pnpm ops:status [--json]`,
 * `pnpm ops:retry-job <id>` and `pnpm ops:replay-event <id>` in a checkout, or `node dist/ops.js
 * …` on a host, against the database `DATABASE_URL` names. Exits 0 when the command did what it
 * says, and 1 with the reason when it couldn't.
 */
const USAGE =
  'Usage: pnpm ops:status [--json] | pnpm ops:retry-job <job id> | ' +
  'pnpm ops:replay-event <event id>';

type Command =
  | { readonly name: 'status'; readonly json: boolean }
  | { readonly name: 'retry-job' | 'replay-event'; readonly id: string };

function exitWith(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readCommand(): Command {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: { json: { type: 'boolean' } },
    });
    const [name, id, ...rest] = positionals;
    if (name === 'status' && id === undefined) return { name, json: values.json === true };
    if ((name === 'retry-job' || name === 'replay-event') && values.json === undefined) {
      if (id === undefined || rest.length > 0) exitWith(USAGE);
      if (!isUuid(id)) exitWith(`${id} is not an id: ids look like 0190f1c2-….\n${USAGE}`);
      return { name, id };
    }
    exitWith(USAGE);
  } catch (error) {
    exitWith(`${message(error)}\n${USAGE}`);
  }
}

async function run(command: Command, container: ReturnType<typeof createContainer>) {
  const { operator } = container;
  switch (command.name) {
    case 'status': {
      const status = await operator.status();
      return command.json ? `${JSON.stringify(status, null, 2)}\n` : statusReport(status);
    }
    case 'retry-job': {
      if (!(await operator.retryJob(command.id))) {
        throw new Error(
          `No failed job has the id ${command.id}: it didn't fail, or it was deleted after 7 days.`,
        );
      }
      return `Job ${command.id} runs again as soon as a worker is free.\n`;
    }
    case 'replay-event': {
      const replay = await operator.replayEvent(command.id);
      const sent = replay.sent.length === 0 ? 'no consumer' : replay.sent.join(', ');
      const done = replay.processed.length === 0 ? 'none' : replay.processed.join(', ');
      return `${replay.eventId} (${replay.type}) went again to ${sent}. Already processed by: ${done}.\n`;
    }
  }
}

const command = readCommand();
const config = loadConfigOrExit();
if (config.data.driver !== 'postgres') {
  exitWith(
    "DATA_DRIVER is memory, so jobs and events live in the API's own memory. Set DATABASE_URL.",
  );
}

const container = createContainer(config, { role: 'script' });
let exitCode = 0;
try {
  // Starts the job queue, which the commands read and enqueue to; a script runs no jobs.
  await container.start();
  process.stdout.write(await run(command, container));
} catch (error) {
  exitCode = 1;
  process.stderr.write(`ops ${command.name} failed: ${message(error)}\n`);
} finally {
  await container.close();
}
process.exit(exitCode);
