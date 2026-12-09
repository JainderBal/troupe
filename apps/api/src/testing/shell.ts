import { execFileSync } from 'node:child_process';

/**
 * The arguments a POSIX shell passes `program` when it runs `command`, as a person pasting it in
 * a terminal would: `sh` runs the line with `program` standing for a function that prints each
 * argument it gets, so nothing else runs.
 */
export function argumentsTo(program: string, command: string): string[] {
  const script = `${program}() { printf '%s\\0' "$@"; }\n${command}`;
  const output = execFileSync('sh', ['-c', script], { encoding: 'utf8' });
  return output.split('\0').slice(0, -1);
}
