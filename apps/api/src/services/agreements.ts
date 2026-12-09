import { type Agreement, agreementFrom } from '../domain/agreements.js';
import { NotFound } from '../domain/errors.js';
import type { EventActor } from '../domain/events.js';
import {
  type CursorValue,
  invalidCursor,
  type Page,
  pageRequest,
  toPage,
} from '../domain/pagination.js';
import type { TermsProposal } from '../domain/terms.js';
import type { Actor } from '../domain/users.js';
import type { IdGenerator } from '../ports/ids.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { Authz } from './authz.js';
import type { EventRecorder } from './events.js';

export interface AgreementRecorderDeps {
  readonly agreements: AgreementRepository;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
}

/**
 * Freezes accepted terms into the project's next agreement (#17). The terms service calls it in
 * the unit that accepts them, under the project's lock, so versions are numbered one at a time
 * and accepted terms always have their agreement.
 */
export class AgreementRecorder {
  readonly #deps: AgreementRecorderDeps;

  constructor(deps: AgreementRecorderDeps) {
    this.#deps = deps;
  }

  async record(proposal: TermsProposal, actor: EventActor, at: Date): Promise<Agreement> {
    const { agreements, events, ids } = this.#deps;
    const previous = await agreements.current(proposal.projectId);
    const agreement = agreementFrom(proposal, previous, ids.next(), at);
    await agreements.insert(agreement);
    await events.record({
      type: 'agreement.created',
      projectId: agreement.projectId,
      actor,
      audience: { kind: 'everyone' },
      payload: {
        agreementId: agreement.id,
        version: agreement.version,
        proposalVersion: agreement.proposalVersion,
        effectiveFrom: agreement.effectiveFrom.toISOString(),
      },
    });
    return agreement;
  }
}

export interface AgreementsInput {
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface AgreementServiceDeps {
  readonly agreements: AgreementRepository;
  readonly authz: Authz;
}

function agreementNotFound(message: string): NotFound {
  return new NotFound('agreement_not_found', message);
}

function versionCursor(values: readonly CursorValue[]): number {
  const [version] = values;
  if (values.length !== 1 || typeof version !== 'number' || !Number.isInteger(version)) {
    throw invalidCursor();
  }
  return version;
}

/** A project's agreements, for its members (#17). Agents may read them too. */
export class AgreementService {
  readonly #deps: AgreementServiceDeps;

  constructor(deps: AgreementServiceDeps) {
    this.#deps = deps;
  }

  /** Newest version first. */
  async list(
    actor: Actor,
    projectId: string,
    input: AgreementsInput = {},
  ): Promise<Page<Agreement>> {
    await this.#deps.authz.require(actor, projectId, 'project.read');
    const page = pageRequest(input);
    const rows = await this.#deps.agreements.list(projectId, {
      before: page.after === null ? null : versionCursor(page.after),
      limit: page.limit,
    });
    return toPage(rows, page.limit, ({ version }) => [version]);
  }

  /** The latest version. @throws NotFound `agreement_not_found` before the first */
  async current(actor: Actor, projectId: string): Promise<Agreement> {
    await this.#deps.authz.require(actor, projectId, 'project.read');
    const agreement = await this.#deps.agreements.current(projectId);
    if (agreement === null) {
      throw agreementNotFound('The members have not agreed on terms yet.');
    }
    return agreement;
  }

  /** @throws NotFound `agreement_not_found` */
  async get(actor: Actor, projectId: string, version: number): Promise<Agreement> {
    await this.#deps.authz.require(actor, projectId, 'project.read');
    const agreement = await this.#deps.agreements.get(projectId, version);
    if (agreement === null) throw agreementNotFound('Agreement not found.');
    return agreement;
  }

  /**
   * The version in force at `time`: the latest one that had taken effect by then. Revenue (#39)
   * splits each sale by it.
   *
   * @throws NotFound `agreement_not_found` before the first took effect
   */
  async at(actor: Actor, projectId: string, time: Date): Promise<Agreement> {
    await this.#deps.authz.require(actor, projectId, 'project.read');
    const agreement = await this.#deps.agreements.at(projectId, time);
    if (agreement === null) throw agreementNotFound('No agreement was in force then.');
    return agreement;
  }
}
