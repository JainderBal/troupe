import {
  type AgentToken,
  expiryOf,
  LAST_USED_PRECISION_MS,
  MAX_AGENT_TOKENS,
  type NewAgentTokenInput,
  parseNewAgentToken,
  prefixOf,
  shownPrefix,
  tokenStatus,
} from '../domain/agent-tokens.js';
import { Conflict, NotFound, Unauthenticated } from '../domain/errors.js';
import { type EventActor, systemActor } from '../domain/events.js';
import { isUuid } from '../domain/ids.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { AgentTokenRepository } from '../repositories/agent-tokens.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import type { AgentTokenSecrets } from './agent-token-secrets.js';
import { accountGone } from './profiles.js';
import { assertWebActor, type Authz } from './authz.js';
import type { EventRecorder } from './events.js';

export interface AgentTokenServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly agentTokens: AgentTokenRepository;
  readonly users: UserRepository;
  readonly projects: ProjectRepository;
  readonly authz: Authz;
  readonly events: EventRecorder;
  readonly secrets: AgentTokenSecrets;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** A token as its person sees it in their list: never revoked, and never with its secret. */
export interface AgentTokenView {
  readonly token: AgentToken;
  readonly status: 'active' | 'expired';
  /** The project it is limited to, by its title now. */
  readonly project: Pick<Project, 'id' | 'title'> | null;
}

/** A token just made, with the one copy of its text there will ever be. */
export interface IssuedAgentToken extends AgentTokenView {
  readonly secret: string;
}

/** Why an agent's call is refused: no token, one that is not valid, or one that ended. */
export type AgentTokenRefusal = 'missing' | 'invalid' | 'expired' | 'revoked' | 'deleted';

export type AgentAuthentication =
  | { readonly ok: true; readonly actor: Actor; readonly token: AgentToken }
  | { readonly ok: false; readonly reason: AgentTokenRefusal };

const REFUSALS: Readonly<Record<AgentTokenRefusal, { code: string; message: string }>> = {
  missing: {
    code: 'agent_token_missing',
    message:
      'Send a Troupe agent token as `Authorization: Bearer trp_…`. Make one in the Troupe web app.',
  },
  invalid: {
    code: 'agent_token_invalid',
    message:
      'Troupe does not know this agent token. Check that it was copied whole, or make a new one.',
  },
  expired: {
    code: 'agent_token_expired',
    message: 'This agent token has expired. Make a new one in the Troupe web app.',
  },
  revoked: {
    code: 'agent_token_revoked',
    message: 'This agent token was revoked. Make a new one in the Troupe web app.',
  },
  deleted: { code: 'account_deleted', message: 'This account has been deleted.' },
};

/** The error for an agent's call that its token does not let through. */
export function agentTokenRefused(reason: AgentTokenRefusal): Unauthenticated {
  const { code, message } = REFUSALS[reason];
  return new Unauthenticated(code, message);
}

/** Prefixes tried before giving up: with 40 random bits, a second is already rare. */
const PREFIX_ATTEMPTS = 3;

function tokenNotFound(): NotFound {
  return new NotFound('token_not_found', 'You have no such token.');
}

/**
 * The token in an `Authorization` header: null when there is none, an empty string when the
 * header holds something else.
 */
function credentialOf(authorization: string | null): string | null {
  if (authorization === null || authorization.trim() === '') return null;
  return /^Bearer +(\S+) *$/i.exec(authorization)?.[1] ?? '';
}

/**
 * Agent tokens (#26): personal tokens with which a creator's own Claude Code calls Troupe's MCP
 * endpoint (#27). People make, list and revoke theirs in the web app; agents can do none of it.
 * A call with a token acts as its person, `via: claude_code`, and only in its project if it is
 * limited to one.
 */
export class AgentTokenService {
  readonly #deps: AgentTokenServiceDeps;

  constructor(deps: AgentTokenServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Makes a token, and returns its text this once: only its hash is kept.
   *
   * @throws Forbidden `agent_not_allowed`: an agent never makes tokens
   * @throws Validation `token_invalid`
   * @throws NotFound `project_not_found` for a project the person is not in
   * @throws Conflict `too_many_tokens`
   */
  async create(actor: Actor, input: NewAgentTokenInput): Promise<IssuedAgentToken> {
    assertWebActor(actor);
    const parsed = parseNewAgentToken(input);
    const { unitOfWork, agentTokens, users, authz, secrets, ids, clock, logger } = this.#deps;
    const issued = await unitOfWork.run(async () => {
      // One at a time per person, so two at once cannot pass the limit together.
      const person = await users.getForUpdate(actor.userId);
      if (person === null || person.deletedAt !== null) throw accountGone();
      const project =
        parsed.projectId === null
          ? null
          : (await authz.require(actor, parsed.projectId, 'project.read')).project;
      const now = clock.now();
      if ((await agentTokens.countActive(actor.userId, now)) >= MAX_AGENT_TOKENS) {
        throw new Conflict(
          'too_many_tokens',
          `You can have ${MAX_AGENT_TOKENS} tokens at a time. Revoke one you no longer use.`,
        );
      }
      for (let attempt = 0; attempt < PREFIX_ATTEMPTS; attempt += 1) {
        const { token: secret, prefix } = secrets.generate();
        const token: AgentToken = {
          id: ids.next(),
          userId: actor.userId,
          name: parsed.name,
          projectId: project?.id ?? null,
          prefix,
          secretHash: secrets.hash(secret),
          createdAt: now,
          expiresAt: expiryOf(now, parsed.expiresInDays),
          lastUsedAt: null,
          revokedAt: null,
        };
        if (!(await agentTokens.insert(token))) continue;
        await this.#record('agent_token.created', actor, token);
        return { token, project, secret };
      }
      throw new Error('No free agent token prefix was found.');
    });
    const { token, project, secret } = issued;
    logger.info(
      {
        tokenId: token.id,
        prefix: shownPrefix(token),
        projectId: token.projectId,
        expiresAt: token.expiresAt?.toISOString() ?? null,
      },
      'agent token created',
    );
    return {
      token,
      status: 'active',
      project: project === null ? null : { id: project.id, title: project.title },
      secret,
    };
  }

  /**
   * The person's tokens, newest first: the active ones and those that expired, until they are
   * purged; revoked ones are gone.
   *
   * @throws Forbidden `agent_not_allowed` for an agent
   */
  async list(actor: Actor): Promise<AgentTokenView[]> {
    assertWebActor(actor);
    const { agentTokens, projects, clock } = this.#deps;
    const tokens = await agentTokens.listForUser(actor.userId);
    const limitedTo = tokens.flatMap(({ projectId }) => (projectId === null ? [] : [projectId]));
    const titled = new Map(
      (await projects.getMany(limitedTo)).map(({ id, title }) => [id, { id, title }]),
    );
    const now = clock.now();
    return tokens.map((token) => ({
      token,
      status: tokenStatus(token, now) === 'active' ? 'active' : 'expired',
      project: token.projectId === null ? null : (titled.get(token.projectId) ?? null),
    }));
  }

  /**
   * The token an agent's call came with, as its person sees it in their list, for the agent to
   * say who it acts as (`whoami`, #27). The token id comes from authentication, never from the
   * agent.
   *
   * @throws NotFound `token_not_found` for another person's token, or one revoked meanwhile
   */
  async current(actor: Actor, tokenId: string): Promise<AgentTokenView> {
    const { agentTokens, projects, clock } = this.#deps;
    const token = await agentTokens.get(actor.userId, tokenId);
    if (token === null || token.revokedAt !== null) throw tokenNotFound();
    const project = token.projectId === null ? null : await projects.get(token.projectId);
    return {
      token,
      status: tokenStatus(token, clock.now()) === 'active' ? 'active' : 'expired',
      project: project === null ? null : { id: project.id, title: project.title },
    };
  }

  /**
   * Revokes one of the person's tokens: the next call with it is refused.
   *
   * @throws Forbidden `agent_not_allowed` for an agent
   * @throws NotFound `token_not_found`, for someone else's or one revoked already too
   */
  async revoke(actor: Actor, tokenId: string): Promise<void> {
    assertWebActor(actor);
    if (!isUuid(tokenId)) throw tokenNotFound();
    const { unitOfWork, agentTokens, clock, logger } = this.#deps;
    const token = await unitOfWork.run(async () => {
      const found = await agentTokens.get(actor.userId, tokenId);
      if (found === null || !(await agentTokens.revoke(actor.userId, tokenId, clock.now()))) {
        throw tokenNotFound();
      }
      await this.#record('agent_token.revoked', actor, found, 'revoked');
      return found;
    });
    logger.info({ tokenId: token.id, prefix: shownPrefix(token) }, 'agent token revoked');
  }

  /**
   * Who is calling with the token in this `Authorization` header. A refusal is an answer, not an
   * exception. Records the use, at most once a minute.
   */
  async authenticate(authorization: string | null): Promise<AgentAuthentication> {
    const { agentTokens, users, secrets, clock, logger } = this.#deps;
    const credential = credentialOf(authorization);
    if (credential === null) return { ok: false, reason: 'missing' };
    const prefix = prefixOf(credential);
    const token = prefix === null ? null : await agentTokens.getByPrefix(prefix);
    const refuse = (reason: AgentTokenRefusal): AgentAuthentication => {
      logger.info(
        { reason, ...(token === null ? {} : { tokenId: token.id }) },
        'agent token refused',
      );
      return { ok: false, reason };
    };
    if (token === null || !secrets.matches(credential, token.secretHash)) {
      return refuse('invalid');
    }
    const now = clock.now();
    const status = tokenStatus(token, now);
    if (status !== 'active') return refuse(status);
    const person = await users.get(token.userId);
    if (person === null || person.deletedAt !== null) return refuse('deleted');
    if (token.lastUsedAt === null) {
      await this.#firstUse(token, now);
    } else {
      await agentTokens.touch(token.id, now, new Date(now.getTime() - LAST_USED_PRECISION_MS));
    }
    const actor: Actor =
      token.projectId === null
        ? { userId: token.userId, via: 'claude_code' }
        : { userId: token.userId, via: 'claude_code', projectId: token.projectId };
    return { ok: true, actor, token };
  }

  /**
   * Revokes the person's tokens limited to a project they left (#14): a token never outlasts the
   * access it was made for. Returns how many.
   */
  async revokeForLeaver(projectId: string, userId: string): Promise<number> {
    const { unitOfWork, agentTokens, clock, logger } = this.#deps;
    const revoked = await unitOfWork.run(async () => {
      const tokens = await agentTokens.revokeForProject(projectId, userId, clock.now());
      for (const token of tokens) {
        await this.#record('agent_token.revoked', systemActor(userId), token, 'left_project');
      }
      return tokens;
    });
    if (revoked.length > 0) {
      logger.info({ projectId, userId, revoked: revoked.length }, 'agent tokens revoked');
    }
    return revoked.length;
  }

  /** Deletes every token of a deleted account (#11). Returns how many. */
  async forgetUser(userId: string): Promise<number> {
    const { unitOfWork, agentTokens, logger } = this.#deps;
    const deleted = await unitOfWork.run(() => agentTokens.deleteForUser(userId));
    if (deleted > 0) logger.info({ userId, deleted }, 'agent tokens deleted');
    return deleted;
  }

  /**
   * Records a token's first use, once however many calls race to it, and tells its person (#57):
   * a use they didn't make is the sign of a stolen token.
   */
  async #firstUse(token: AgentToken, at: Date): Promise<void> {
    const { unitOfWork, agentTokens } = this.#deps;
    await unitOfWork.run(async () => {
      if (!(await agentTokens.markFirstUse(token.id, at))) return;
      await this.#record(
        'agent_token.first_used',
        { userId: token.userId, via: 'claude_code' },
        token,
      );
    });
  }

  /** On its person's own stream only: a token belongs to no project's feed. */
  async #record(
    type: 'agent_token.created' | 'agent_token.first_used' | 'agent_token.revoked',
    actor: EventActor,
    token: AgentToken,
    reason?: 'revoked' | 'left_project',
  ): Promise<void> {
    await this.#deps.events.record({
      type,
      projectId: null,
      actor: { userId: actor.userId, via: actor.via },
      audience: { kind: 'users', userIds: [token.userId] },
      payload: {
        tokenId: token.id,
        prefix: shownPrefix(token),
        limitedTo: token.projectId,
        ...(reason === undefined ? {} : { reason }),
      },
    });
  }
}
