import { DATA_EXPORT_FORMAT } from '../domain/data-exports.js';
import { normalizeEmailAddress } from '../domain/email.js';
import { Unavailable } from '../domain/errors.js';
import {
  confirmable,
  doneRequest,
  isPrivacyToken,
  pendingPrivacyRequest,
  type PrivacyRequestKind,
  privacyRequestNotFound,
} from '../domain/privacy-requests.js';
import type { Campaign } from '../domain/campaigns.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { CampaignRepository } from '../repositories/campaigns.js';
import type { InvitationRepository } from '../repositories/invitations.js';
import type { IncomeRepository } from '../repositories/ledger.js';
import type { PledgeRepository } from '../repositories/pledges.js';
import type { PrivacyRequestRepository } from '../repositories/privacy-requests.js';
import type { ProjectRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { EmailService } from './email/email-service.js';
import { privacyRequestEmail } from './email/privacy.js';
import type { PledgeService } from './pledges.js';
import { hashSecretToken, newSecretToken } from './secret-tokens.js';

export interface PrivacyRequestServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly requests: PrivacyRequestRepository;
  readonly pledges: PledgeRepository;
  /** Cancels what an erased backer's own link could still cancel. */
  readonly backers: PledgeService;
  readonly campaigns: CampaignRepository;
  readonly projects: ProjectRepository;
  readonly income: IncomeRepository;
  readonly invitations: InvitationRepository;
  readonly email: EmailService;
  /** False while Troupe sends no email (#32): no request could be confirmed. */
  readonly emailEnabled: boolean;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The web app's origin: the emailed link opens its page that confirms the request. */
  readonly webUrl: string;
}

export interface PrivacyRequestInput {
  readonly email: string;
  readonly kind: PrivacyRequestKind;
}

/** How many of each an erasure touched. */
export interface Erased {
  /** Pledges that forgot the address; those still cancellable were cancelled first. */
  readonly pledges: number;
  /** Payments that forgot it. */
  readonly payments: number;
  /** Invitations to it, deleted. */
  readonly invitations: number;
}

/** What a confirmed request did. */
export type PrivacyOutcome =
  | { readonly kind: 'export'; readonly archive: BackerArchive }
  | { readonly kind: 'erase'; readonly erased: Erased };

/** What Troupe keeps under an address with no account (#58), as its export holds it. */
export type BackerArchive = Awaited<ReturnType<PrivacyRequestService['archiveOf']>>;

const ABOUT =
  'What Troupe keeps under this email address, as of exportedAt: your pledges, your payments ' +
  'and the invitations sent to it. Amounts are in cents. An account of yours, if you have one, ' +
  'has its own export in the app.';

function utcText(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * Requests from people with no account (#58): backers, buyers and people invited by address. The
 * answer is the same whether or not Troupe keeps anything under the address; only the person who
 * reads that mailbox can confirm, through the emailed link. A confirmed export returns everything
 * kept under the address; a confirmed erasure cancels the pledges still cancellable and removes the
 * address from pledges, payments and invitations, leaving the books whole. The suppression list
 * keeps only a hash of the address, so an unsubscribe still holds.
 */
export class PrivacyRequestService {
  readonly #deps: PrivacyRequestServiceDeps;

  constructor(deps: PrivacyRequestServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Takes a request and emails the link that confirms it, throttled like any public form's.
   *
   * @throws Validation `invalid_email_address`
   * @throws Unavailable `privacy_requests_unavailable` while Troupe sends no email
   */
  async request(input: PrivacyRequestInput): Promise<void> {
    const { unitOfWork, requests, email, emailEnabled, ids, clock, logger, webUrl } = this.#deps;
    if (!emailEnabled) {
      throw new Unavailable(
        'privacy_requests_unavailable',
        'Troupe sends no email yet, so it cannot confirm a request. Ask the team that runs it.',
      );
    }
    const address = normalizeEmailAddress(input.email);
    const { token, hash } = newSecretToken();
    const request = pendingPrivacyRequest(ids.next(), input.kind, address, hash, clock.now());
    await unitOfWork.run(async () => {
      await requests.insert(request);
      await email.queue({
        to: address,
        template: privacyRequestEmail,
        // Anyone can ask in anyone's name, so it is throttled like any public form's email.
        source: 'public_form',
        data: {
          kind: input.kind,
          // In the fragment, which browsers never send to a server or a referrer.
          url: `${webUrl}/privacy#token=${token}`,
          until: utcText(request.expiresAt),
        },
      });
    });
    logger.info({ requestId: request.id, kind: input.kind }, 'privacy request received');
  }

  /**
   * Runs the request a link confirms, once.
   *
   * @throws NotFound `privacy_request_not_found` for a link unknown, used or expired
   */
  async confirm(token: string): Promise<PrivacyOutcome> {
    if (!isPrivacyToken(token)) throw privacyRequestNotFound();
    const { unitOfWork, requests, clock, logger } = this.#deps;
    const hash = hashSecretToken(token);
    const { id, outcome } = await unitOfWork.run(async () => {
      const request = await requests.byTokenHash(hash, { forUpdate: true });
      const now = clock.now();
      if (request === null || !confirmable(request, now)) throw privacyRequestNotFound();
      const address = request.email!;
      const done: PrivacyOutcome =
        request.kind === 'export'
          ? { kind: 'export', archive: await this.archiveOf(address, now) }
          : { kind: 'erase', erased: await this.#erase(address) };
      await requests.update(doneRequest(request, now));
      return { id: request.id, outcome: done };
    });
    logger.info({ requestId: id, kind: outcome.kind }, 'privacy request done');
    return outcome;
  }

  /** Everything kept under the address, as of `at`. */
  async archiveOf(address: string, at: Date) {
    const { pledges, campaigns, projects, income, invitations } = this.#deps;
    const pledged = await pledges.listByEmail(address);
    const paid = await income.paidBy(address);
    const invited = await invitations.listForEmail(address);
    const campaignById = new Map<string, Campaign | null>();
    for (const { campaignId } of pledged) {
      if (!campaignById.has(campaignId))
        campaignById.set(campaignId, await campaigns.get(campaignId));
    }
    const projectIds = new Set([
      ...[...campaignById.values()].flatMap((campaign) => (campaign ? [campaign.projectId] : [])),
      ...paid.map(({ projectId }) => projectId),
      ...invited.map(({ projectId }) => projectId),
    ]);
    const titles = new Map(
      (await projects.getMany([...projectIds])).map(({ id, title }) => [id, title]),
    );
    const iso = (date: Date | null) => (date === null ? null : date.toISOString());
    return {
      format: DATA_EXPORT_FORMAT,
      exportedAt: at.toISOString(),
      about: ABOUT,
      email: address,
      pledges: pledged.map((pledge) => {
        const campaign = campaignById.get(pledge.campaignId) ?? null;
        return {
          id: pledge.id,
          projectTitle: campaign === null ? null : (titles.get(campaign.projectId) ?? null),
          amountCents: pledge.amountCents,
          currency: campaign?.currency ?? null,
          rewardTitle:
            campaign?.rewards.find(({ id: rewardId }) => rewardId === pledge.rewardId)?.title ??
            null,
          status: pledge.status,
          createdAt: pledge.createdAt.toISOString(),
          activatedAt: iso(pledge.activatedAt),
          cancelledAt: iso(pledge.cancelledAt),
          paidAt: iso(pledge.paidAt),
          refundedCents: pledge.refundedCents,
          endedAt: iso(pledge.endedAt),
        };
      }),
      payments: paid.map((payment) => ({
        id: payment.id,
        projectTitle: titles.get(payment.projectId) ?? null,
        kind: payment.kind,
        amountCents: payment.amountCents,
        currency: payment.currency,
        refundedCents: payment.refundedCents,
        status: payment.status,
        payerCountry: payment.payerCountry,
        paidAt: payment.paidAt.toISOString(),
      })),
      invitations: invited.map((invitation) => ({
        id: invitation.id,
        projectTitle: titles.get(invitation.projectId) ?? null,
        status: invitation.status,
        createdAt: invitation.createdAt.toISOString(),
        expiresAt: invitation.expiresAt.toISOString(),
        respondedAt: iso(invitation.respondedAt),
      })),
    };
  }

  async #erase(address: string): Promise<Erased> {
    const { backers, income, invitations } = this.#deps;
    return {
      pledges: await backers.forgetBacker(address),
      payments: await income.forgetPayer(address),
      invitations: await invitations.deleteForEmail(address),
    };
  }
}
