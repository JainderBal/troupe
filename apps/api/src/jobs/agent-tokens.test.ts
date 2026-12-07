import { describe, expect, it, vi } from 'vitest';
import type { NumberedEvent } from '../domain/events.js';
import type { AgentTokenService } from '../services/agent-tokens.js';
import { stubJobServices } from '../testing/jobs.js';
import { agentTokensConsumer } from './agent-tokens.js';
import { EVENT_CONSUMERS, jobsWith } from './index.js';

const PROJECT = '00000000-0000-7000-8000-000000000001';
const USER = '00000000-0000-7000-8000-000000000002';

function services() {
  const revokeForLeaver = vi.fn(() => Promise.resolve(1));
  const forgetUser = vi.fn(() => Promise.resolve(2));
  const agentTokens = { revokeForLeaver, forgetUser } as unknown as AgentTokenService;
  return { revokeForLeaver, forgetUser, services: stubJobServices({ agentTokens }) };
}

describe('agentTokensConsumer', () => {
  it("revokes a leaver's tokens limited to the project they left", async () => {
    const { revokeForLeaver, forgetUser, services: jobServices } = services();
    const event = {
      type: 'member.left',
      projectId: PROJECT,
      payload: { membershipId: PROJECT, userId: USER, reason: 'removed' },
    } as unknown as NumberedEvent;

    await agentTokensConsumer.handle(event, jobServices);

    expect(revokeForLeaver).toHaveBeenCalledWith(PROJECT, USER);
    expect(forgetUser).not.toHaveBeenCalled();
  });

  it('deletes the tokens of a deleted account', async () => {
    const { revokeForLeaver, forgetUser, services: jobServices } = services();
    const event = {
      type: 'user.deleted',
      projectId: null,
      payload: { userId: USER },
    } as unknown as NumberedEvent;

    await agentTokensConsumer.handle(event, jobServices);

    expect(forgetUser).toHaveBeenCalledWith(USER);
    expect(revokeForLeaver).not.toHaveBeenCalled();
  });

  it('refuses an event without the person it is about: a bug, retried and then failed', async () => {
    const { services: jobServices } = services();
    const event = { type: 'member.left', projectId: PROJECT, payload: {} } as NumberedEvent;
    await expect(agentTokensConsumer.handle(event, jobServices)).rejects.toThrow();
  });

  it('runs on its own queue, among the consumers', () => {
    expect(agentTokensConsumer.types).toEqual(['member.left', 'user.deleted']);
    expect(EVENT_CONSUMERS).toContain(agentTokensConsumer);
    expect(jobsWith(EVENT_CONSUMERS).map(({ name }) => name)).toContain('events.agent-tokens');
  });
});
