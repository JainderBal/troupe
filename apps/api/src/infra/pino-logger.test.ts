import { describe, expect, it } from 'vitest';
import { Secret } from '../config/secret.js';
import { createPinoLogger, REDACTED, redact } from './pino-logger.js';

function capture(level = 'info') {
  const lines: string[] = [];
  const logger = createPinoLogger({
    level,
    base: { service: 'troupe-api' },
    destination: { write: (line: string) => void lines.push(line) },
  });
  const parsed = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { logger, lines, parsed };
}

describe('createPinoLogger', () => {
  it('writes JSON lines with a level label, an ISO time and the base fields', () => {
    const { logger, parsed } = capture();
    logger.info({ requestId: 'req-12345678', status: 200 }, 'request');
    expect(parsed()).toEqual([
      {
        level: 'info',
        time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) as string,
        service: 'troupe-api',
        requestId: 'req-12345678',
        status: 200,
        msg: 'request',
      },
    ]);
  });

  it('skips entries below the configured level', () => {
    const { logger, lines } = capture('warn');
    logger.debug({}, 'debug');
    logger.info({}, 'info');
    logger.warn({}, 'warn');
    logger.error({}, 'error');
    expect(lines).toHaveLength(2);
  });

  it('never writes secrets, at any depth', () => {
    const { logger, lines, parsed } = capture();
    logger.error(
      {
        headers: {
          authorization: 'Bearer tok-AAA111',
          cookie: '__session=tok-BBB222',
          'x-api-key': 'key-CCC333',
        },
        stripe: { secretKey: 'sk_test_DDD444', webhookSecret: 'whsec_EEE555' },
        nested: { deeper: { password: 'pw-FFF666', clientSecret: { value: 'GGG777' } } },
        list: [{ sessionToken: 'tok-HHH888' }],
        config: new Secret('sk-ant-III999'),
        databaseUrl: 'postgres://troupe:JJJ000@db/troupe',
        usage: { inputTokens: 120, outputTokens: 30 },
        path: '/api/v1/projects',
      },
      'something failed',
    );

    const output = lines.join('');
    for (const value of [
      'AAA111',
      'BBB222',
      'CCC333',
      'DDD444',
      'EEE555',
      'FFF666',
      'GGG777',
      'HHH888',
      'III999',
      'JJJ000',
    ]) {
      expect(output).not.toContain(value);
    }
    const [line] = parsed();
    expect(line).toMatchObject({
      headers: { authorization: REDACTED, cookie: REDACTED, 'x-api-key': REDACTED },
      stripe: { secretKey: REDACTED, webhookSecret: REDACTED },
      nested: { deeper: { password: REDACTED, clientSecret: REDACTED } },
      list: [{ sessionToken: REDACTED }],
      config: REDACTED,
      databaseUrl: REDACTED,
      usage: { inputTokens: 120, outputTokens: 30 },
      path: '/api/v1/projects',
    });
  });

  it('redacts child bindings too', () => {
    const { logger, lines } = capture();
    logger.child({ requestId: 'req-1', token: 'tok-KKK111' }).info({}, 'child entry');
    expect(lines.join('')).not.toContain('KKK111');
    expect(lines.join('')).toContain('req-1');
  });
});

describe('redact', () => {
  it('leaves scalars, class instances and non-sensitive keys alone', () => {
    const date = new Date('2026-01-01T00:00:00.000Z');
    expect(redact('plain')).toBe('plain');
    expect(redact(null)).toBeNull();
    expect(redact(date)).toBe(date);
    expect(redact({ when: date, ok: true, token: 5 })).toEqual({ when: date, ok: true, token: 5 });
    expect(redact(Object.assign(Object.create(null) as object, { secret: 's' }))).toEqual({
      secret: REDACTED,
    });
  });

  it('stops descending after a fixed depth', () => {
    let deep: Record<string, unknown> = { password: 'leaf' };
    for (let i = 0; i < 12; i += 1) deep = { child: deep };
    expect(JSON.stringify(redact(deep))).toContain('leaf');
    expect(JSON.stringify(redact({ child: { child: { password: 'near' } } }))).not.toContain(
      'near',
    );
  });
});
