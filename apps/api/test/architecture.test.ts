import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const apiRoot = fileURLToPath(new URL('../', import.meta.url));
const depcruise = fileURLToPath(new URL('../node_modules/.bin/depcruise', import.meta.url));
const config = fileURLToPath(new URL('../.dependency-cruiser.cjs', import.meta.url));

function cruise(cwd: string): { exitCode: number; output: string } {
  try {
    const output = execFileSync(depcruise, ['src', '--config', config, '--output-type', 'err'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { exitCode: 0, output };
  } catch (error) {
    const failure = error as { status: number; stdout: string };
    return { exitCode: failure.status, output: failure.stdout };
  }
}

describe('layer rules (dependency-cruiser)', () => {
  it('pass on the real source tree', () => {
    const result = cruise(apiRoot);
    expect(result.output).toContain('no dependency violations found');
    expect(result.exitCode).toBe(0);
  }, 30_000);

  it('fail on a forbidden import', () => {
    const fixture = fileURLToPath(new URL('./fixtures/arch/', import.meta.url));
    const result = cruise(fixture);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain('domain-is-pure');
    expect(result.output).toContain('controllers-call-services');
  }, 30_000);
});
