import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const apiRoot = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Starts a real entry point (`src/main.ts` or `src/worker.ts`) in a child process with only the
 * given variables: the developer's own environment and .env never leak in.
 */
export function startEntry(entry: 'main' | 'worker', env: Readonly<Record<string, string>>) {
  const child = spawn(process.execPath, ['--import', 'tsx', `src/${entry}.ts`], {
    cwd: apiRoot,
    env: { PATH: process.env.PATH ?? '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const closed = once(child, 'close') as Promise<[number | null, NodeJS.Signals | null]>;
  return { child, closed, output: () => ({ stdout, stderr }) };
}

export type EntryProcess = ReturnType<typeof startEntry>;

export function startMain(env: Readonly<Record<string, string>>): EntryProcess {
  return startEntry('main', env);
}

export function startWorker(env: Readonly<Record<string, string>>): EntryProcess {
  return startEntry('worker', env);
}

export function logLines(stdout: string): Record<string, unknown>[] {
  return stdout
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

export async function waitFor<T>(read: () => T | undefined, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('Timed out waiting for the process.');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Resolves with the port once the server logs that it is listening. */
export function listeningPort(run: EntryProcess): Promise<number> {
  return waitFor(() => {
    const line = logLines(run.output().stdout).find((entry) => entry.msg === 'listening');
    return typeof line?.port === 'number' ? line.port : undefined;
  });
}

/** Resolves once the process has logged `message`. */
export function logged(run: EntryProcess, message: string): Promise<Record<string, unknown>> {
  return waitFor(() => logLines(run.output().stdout).find((entry) => entry.msg === message));
}
