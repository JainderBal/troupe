import { systemActor } from '../domain/events.js';
import {
  changeMemberKit,
  checkKitTemplate,
  defaultKitTemplate,
  emptyMemberKit,
  fillKit,
  type FilledKit,
  KIT_TEXTS,
  type KitTemplate,
  type KitTemplateInput,
  type MemberKit,
  type MemberKitInput,
  memberLink,
  postRelease,
  releaseReminderDue,
} from '../domain/kits.js';
import { inWorkspace } from '../domain/policies.js';
import type { Membership } from '../domain/projects.js';
import type { ActorChannel, Actor, User } from '../domain/users.js';
import { assertVersion } from '../domain/versioning.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { AgreementRepository } from '../repositories/agreements.js';
import type { ApplicationRepository } from '../repositories/applications.js';
import type { KitRepository } from '../repositories/kits.js';
import type { PageVisitRepository } from '../repositories/page-visits.js';
import type { PledgeRepository } from '../repositories/pledges.js';
import type { MembershipRepository } from '../repositories/projects.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { Authz } from './authz.js';
import type { EventRecorder } from './events.js';

export interface KitServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly kits: KitRepository;
  readonly memberships: MembershipRepository;
  readonly agreements: AgreementRepository;
  readonly pageVisits: PageVisitRepository;
  readonly applications: ApplicationRepository;
  /** The pledges each member's link brought (#97). */
  readonly pledges: PledgeRepository;
  readonly events: EventRecorder;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The web app's origin, which members' links lead to (#92). */
  readonly webUrl: string;
}

/** What a member's own link brought in so far. */
export interface KitCounts {
  readonly visits: number;
  readonly applications: number;
  /** The active pledges it brought to the project's campaign (#97). */
  readonly backers: number;
}

/** A member's own kit, as they read it. */
export interface KitView {
  readonly template: KitTemplate;
  readonly kit: FilledKit & {
    readonly membershipId: string;
    readonly refCode: string;
    readonly releasePostUrl: string | null;
    readonly releasePostedAt: Date | null;
    /** How the kit last changed; null while it has never changed. */
    readonly via: ActorChannel | null;
    readonly updatedAt: Date | null;
  };
  readonly counts: KitCounts;
  /** The day everyone releases their part, from the agreement in force; null without one. */
  readonly releaseDate: string | null;
}

/** One member on release day: whether their part is posted, and where. */
export interface ReleaseEntry {
  readonly membership: Membership;
  readonly user: User;
  readonly releasePostUrl: string | null;
  readonly releasePostedAt: Date | null;
}

export interface ReleaseBoard {
  readonly releaseDate: string | null;
  readonly members: readonly ReleaseEntry[];
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * The pitch and release kit (#52). Owners write the template; each member keeps their own copy
 * of the texts and their own link, sees what that link brought in, and marks their part posted on
 * release day, when Troupe reminds whoever hasn't. Troupe never posts, sends a DM, or opens the
 * links members give it.
 */
export class KitService {
  readonly #deps: KitServiceDeps;

  constructor(deps: KitServiceDeps) {
    this.#deps = deps;
  }

  /**
   * The actor's own kit, with the project's template. Everyone in the project has one, joining
   * members too, as everything in it is public.
   *
   * @throws NotFound `project_not_found`
   */
  async get(actor: Actor, projectId: string): Promise<KitView> {
    const { project, membership } = await this.#deps.authz.require(
      actor,
      projectId,
      'project.read',
    );
    const [template, kit] = await Promise.all([
      this.#template(projectId),
      this.#deps.kits.memberKit(membership.id),
    ]);
    return this.#view(project.pageToken, project.pageStatus, membership, template, kit);
  }

  /**
   * Replaces the template, as of `expectedVersion`. A text left blank, or null, is Troupe's own
   * again. The same template again changes nothing.
   *
   * @throws Forbidden `not_allowed` for anyone but an owner, `agent_not_allowed` for an agent
   * @throws PreconditionFailed `stale_version`
   * @throws Validation `kit_invalid`
   * @throws Conflict `project_done`
   */
  async setTemplate(
    actor: Actor,
    projectId: string,
    input: KitTemplateInput,
    expectedVersion: number,
  ): Promise<KitTemplate> {
    const { unitOfWork, authz, kits, events, clock, logger } = this.#deps;
    return unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'kit.manage', { forUpdate: true });
      const current = await this.#template(projectId);
      assertVersion(current.version, expectedVersion, 'kit template');
      const next = checkKitTemplate(current, input, actor.userId, clock.now());
      const fields = (['autoDmKeyword', ...KIT_TEXTS] as const).filter(
        (field) => next[field] !== current[field],
      );
      if (fields.length === 0) return current;
      await kits.saveTemplate(next);
      await events.record({
        type: 'kit.template_updated',
        projectId,
        actor,
        audience: { kind: 'everyone' },
        payload: { version: next.version, fields },
      });
      logger.info({ projectId, version: next.version }, 'kit template updated');
      return next;
    });
  }

  /**
   * Changes the actor's own texts: each one given is theirs from now on, and null or blank goes
   * back to the template's. By hand or through their own Claude Code.
   *
   * @throws Validation `kit_invalid`
   * @throws Conflict `project_done`
   */
  async updateMine(actor: Actor, projectId: string, input: MemberKitInput): Promise<KitView> {
    const { unitOfWork, authz, kits, clock, logger } = this.#deps;
    return unitOfWork.run(async () => {
      const { project, membership } = await authz.require(actor, projectId, 'kit.edit', {
        forUpdate: true,
      });
      const now = clock.now();
      const kit =
        (await kits.memberKit(membership.id)) ??
        emptyMemberKit(projectId, membership.id, now, actor.via);
      const changed = changeMemberKit(kit, input, actor.via, now);
      if (changed.changed.length > 0) {
        await kits.saveMemberKit(changed.kit);
        logger.info(
          { projectId, membershipId: membership.id, fields: changed.changed, via: actor.via },
          'member kit updated',
        );
      }
      const template = await this.#template(projectId);
      return this.#view(project.pageToken, project.pageStatus, membership, template, changed.kit);
    });
  }

  /**
   * Marks the actor's part posted on release day, at `url`: an https link that Troupe never
   * opens. Posting again moves the link. Everyone in the project sees it.
   *
   * @throws Validation `release_post_invalid`
   * @throws Conflict `project_done`
   */
  async markReleasePosted(actor: Actor, projectId: string, url: string): Promise<KitView> {
    const { unitOfWork, authz, kits, events, clock, logger } = this.#deps;
    return unitOfWork.run(async () => {
      const { project, membership } = await authz.require(actor, projectId, 'kit.edit', {
        forUpdate: true,
      });
      const now = clock.now();
      const kit =
        (await kits.memberKit(membership.id)) ??
        emptyMemberKit(projectId, membership.id, now, actor.via);
      const posted = postRelease(kit, url, actor.via, now);
      if (posted.releasePostUrl !== kit.releasePostUrl) {
        await kits.saveMemberKit(posted);
        await events.record({
          type: 'release.posted',
          projectId,
          actor,
          audience: { kind: 'everyone' },
          payload: { membershipId: membership.id, userId: actor.userId },
        });
        logger.info({ projectId, membershipId: membership.id }, 'release posted');
      }
      const template = await this.#template(projectId);
      return this.#view(project.pageToken, project.pageStatus, membership, template, posted);
    });
  }

  /**
   * Who has posted their part, and where: everyone in the project sees everyone, earliest joined
   * first.
   *
   * @throws NotFound `project_not_found`
   */
  async releaseBoard(actor: Actor, projectId: string): Promise<ReleaseBoard> {
    const { authz, kits, memberships, agreements } = this.#deps;
    await authz.require(actor, projectId, 'project.read');
    const [members, memberKits, agreement] = await Promise.all([
      memberships.list(projectId),
      kits.memberKits(projectId),
      agreements.current(projectId),
    ]);
    const byMember = new Map(memberKits.map((kit) => [kit.membershipId, kit]));
    return {
      releaseDate: agreement?.releaseDate ?? null,
      members: members.map(({ membership, user }) => {
        const kit = byMember.get(membership.id);
        return {
          membership,
          user,
          releasePostUrl: kit?.releasePostUrl ?? null,
          releasePostedAt: kit?.releasePostedAt ?? null,
        };
      }),
    };
  }

  /**
   * Reminds, once, each member who works in a project and hasn't marked their part posted, on
   * the release date of the agreement in force, from 9:00 in the project's time zone: the
   * `release.remind` job, every quarter of an hour. A project in an unknown time zone is never
   * reminded.
   *
   * @returns how many members it reminded
   */
  async sweepReleaseReminders(): Promise<number> {
    const { unitOfWork, kits, memberships, events, clock, logger } = this.#deps;
    const now = clock.now();
    // Every time zone's day is within a day of UTC's.
    const from = new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10);
    const to = new Date(now.getTime() + DAY_MS).toISOString().slice(0, 10);
    let reminded = 0;
    for (const { projectId, timezone, releaseDate } of await kits.releaseCandidates(from, to)) {
      if (!releaseReminderDue(now, timezone, releaseDate)) continue;
      reminded += await unitOfWork.run(async () => {
        const [members, memberKits] = await Promise.all([
          memberships.list(projectId),
          kits.memberKits(projectId),
        ]);
        const posted = new Set(
          memberKits.filter((kit) => kit.releasePostUrl !== null).map((kit) => kit.membershipId),
        );
        let count = 0;
        for (const { membership } of members) {
          if (!inWorkspace(membership.role) || posted.has(membership.id)) continue;
          if (!(await kits.remind(projectId, membership.id, releaseDate, now))) continue;
          await events.record({
            type: 'release.reminded',
            projectId,
            actor: systemActor(membership.userId),
            audience: { kind: 'users', userIds: [membership.userId] },
            payload: { membershipId: membership.id, userId: membership.userId, releaseDate },
          });
          count += 1;
        }
        return count;
      });
    }
    if (reminded > 0) logger.info({ reminded }, 'release day reminders sent');
    return reminded;
  }

  async #template(projectId: string): Promise<KitTemplate> {
    return (await this.#deps.kits.template(projectId)) ?? defaultKitTemplate(projectId);
  }

  async #view(
    pageToken: string | null,
    pageStatus: KitView['kit']['pageStatus'],
    membership: Membership,
    template: KitTemplate,
    kit: MemberKit | null,
  ): Promise<KitView> {
    const { pageVisits, applications, pledges, agreements, webUrl } = this.#deps;
    const link = memberLink(webUrl, pageToken, membership.refCode);
    const [visits, referred, backers, agreement] = await Promise.all([
      pageVisits.memberTotal(membership.projectId, membership.id),
      applications.countReferred(membership.id),
      pledges.countReferred(membership.projectId, membership.refCode),
      agreements.current(membership.projectId),
    ]);
    return {
      template,
      kit: {
        ...fillKit(template, kit, link, pageStatus),
        membershipId: membership.id,
        refCode: membership.refCode,
        releasePostUrl: kit?.releasePostUrl ?? null,
        releasePostedAt: kit?.releasePostedAt ?? null,
        via: kit?.via ?? null,
        updatedAt: kit?.updatedAt ?? null,
      },
      counts: { visits, applications: referred, backers },
      releaseDate: agreement?.releaseDate ?? null,
    };
  }
}
