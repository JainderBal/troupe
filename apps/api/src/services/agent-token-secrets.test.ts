import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { prefixOf } from '../domain/agent-tokens.js';
import { AgentTokenSecrets } from './agent-token-secrets.js';

const pepper = () => randomBytes(32).toString('base64url');

describe('AgentTokenSecrets', () => {
  it('makes well-formed tokens, each different', () => {
    const secrets = new AgentTokenSecrets(pepper());
    const made = Array.from({ length: 50 }, () => secrets.generate());
    for (const { token, prefix } of made) expect(prefixOf(token)).toBe(prefix);
    expect(new Set(made.map(({ token }) => token)).size).toBe(50);
    expect(new Set(made.map(({ prefix }) => prefix)).size).toBe(50);
  });

  it('keeps a keyed hash that matches its token alone', () => {
    const secrets = new AgentTokenSecrets(pepper());
    const { token } = secrets.generate();
    const hash = secrets.hash(token);

    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(secrets.hash(token));
    expect(secrets.matches(token, hash)).toBe(true);
    expect(secrets.matches(secrets.generate().token, hash)).toBe(false);
    expect(secrets.matches(`${token}x`, hash)).toBe(false);
    expect(secrets.matches(token, hash.slice(2))).toBe(false);
    expect(secrets.matches(token, 'not hex')).toBe(false);
  });

  it('hashes with its pepper: another server, or a copy of the database, cannot match', () => {
    const ours = new AgentTokenSecrets(pepper());
    const theirs = new AgentTokenSecrets(pepper());
    const { token } = ours.generate();

    expect(theirs.matches(token, ours.hash(token))).toBe(false);
    expect(theirs.hash(token)).not.toBe(ours.hash(token));
  });

  it('refuses a pepper shorter than 32 characters', () => {
    expect(() => new AgentTokenSecrets('x'.repeat(31))).toThrow(/at least 32 characters/);
  });
});
