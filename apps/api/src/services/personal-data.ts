import { DATA_EXPORT_FORMAT } from '../domain/data-exports.js';
import { preferencesFrom } from '../domain/notifications.js';
import type { ApplicationRepository } from '../repositories/applications.js';
import type { AgentTokenRepository } from '../repositories/agent-tokens.js';
import type { AssetRepository } from '../repositories/assets.js';
import type { ChatRepository } from '../repositories/chat.js';
import type { ContributionRepository } from '../repositories/contributions.js';
import type { CreditRepository } from '../repositories/credits.js';
import type { NotificationRepository } from '../repositories/notifications.js';
import type { TransferRepository } from '../repositories/payouts.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import type { RoleRepository } from '../repositories/roles.js';
import type { SecurityEventRepository } from '../repositories/security-events.js';
import type { SettleUpRepository } from '../repositories/settle-ups.js';
import type { SubmissionRepository } from '../repositories/submissions.js';
import type { TaskRepository } from '../repositories/tasks.js';
import type { UserRepository } from '../repositories/users.js';
import type { MoneyService } from './money.js';

/**
 * Every row of one person's in a single read: a page this large holds all of anyone's, so the
 * export needs no paging.
 */
const EVERYTHING = 100_000;

/** What the archive says about itself, for whoever opens it. */
const ABOUT =
  'Everything Troupe keeps about you, as of exportedAt: your profile and settings, the ' +
  'projects you were in, what you applied with, the messages you wrote and haven’t ' +
  'deleted, the tasks assigned to you, the work you handed in, the money you declared, paid ' +
  'in and were paid, your credits, your agent tokens (never their secrets) and your security ' +
  'log. Other people appear only through the titles of the projects and roles you shared. ' +
  'Amounts are in cents.';

export interface PersonalDataDeps {
  readonly users: UserRepository;
  readonly memberships: MembershipRepository;
  readonly projects: ProjectRepository;
  readonly roles: RoleRepository;
  readonly applications: ApplicationRepository;
  readonly assets: AssetRepository;
  readonly chat: ChatRepository;
  readonly tasks: TaskRepository;
  readonly submissions: SubmissionRepository;
  readonly settleUps: SettleUpRepository;
  readonly contributions: ContributionRepository;
  readonly transfers: TransferRepository;
  readonly credits: CreditRepository;
  readonly agentTokens: AgentTokenRepository;
  readonly securityEvents: SecurityEventRepository;
  readonly notifications: NotificationRepository;
  readonly money: MoneyService;
}

function iso(date: Date | null): string | null {
  return date === null ? null : date.toISOString();
}

/** The archive an export holds (#58), described in `docs/privacy/data-inventory.md`. */
export type PersonalArchive = NonNullable<Awaited<ReturnType<PersonalData['collect']>>>;

/** Gathers everything Troupe keeps about one person, for their export (#58). */
export class PersonalData {
  readonly #deps: PersonalDataDeps;

  constructor(deps: PersonalDataDeps) {
    this.#deps = deps;
  }

  /** The person's archive as of `at`; null for someone Troupe doesn't know. */
  async collect(userId: string, at: Date) {
    const d = this.#deps;
    const user = await d.users.get(userId);
    if (user === null) return null;
    const memberships = await d.memberships.historyOf(userId);
    const applications = await d.applications.listOf(userId, { before: null, limit: EVERYTHING });
    const messages = await d.chat.messagesBy(userId);
    const tasks = await d.tasks.assignedTo(userId);
    const submissions = await d.submissions.listBy(userId);
    const settleUps = await d.settleUps.declaredBy(userId);
    const contributions = await d.contributions.ofUser(userId, {
      status: null,
      before: null,
      limit: EVERYTHING,
    });
    const transfers = await d.transfers.ofUser(userId, { before: null, limit: EVERYTHING });
    const credits = await d.credits.listOf(userId, {
      withHidden: true,
      after: null,
      limit: EVERYTHING,
    });
    const securityEvents = await d.securityEvents.listOf(userId, {
      after: null,
      limit: EVERYTHING,
    });

    const projectIds = new Set([
      ...memberships.map(({ projectId }) => projectId),
      ...applications.map(({ projectId }) => projectId),
      ...messages.map(({ projectId }) => projectId),
      ...tasks.map(({ projectId }) => projectId),
      ...submissions.map(({ projectId }) => projectId),
      ...settleUps.map(({ projectId }) => projectId),
      ...contributions.map(({ projectId }) => projectId),
      ...transfers.map(({ projectId }) => projectId),
    ]);
    const titles = new Map(
      (await d.projects.getMany([...projectIds])).map(({ id, title }) => [id, title]),
    );
    const projectTitle = (projectId: string) => titles.get(projectId) ?? null;
    const roleTitles = new Map<string, string | null>();
    const roleTitle = async (projectId: string, roleId: string | null) => {
      if (roleId === null) return null;
      if (!roleTitles.has(roleId)) {
        roleTitles.set(roleId, (await d.roles.get(projectId, roleId))?.title ?? null);
      }
      return roleTitles.get(roleId) ?? null;
    };

    return {
      format: DATA_EXPORT_FORMAT,
      exportedAt: at.toISOString(),
      about: ABOUT,
      profile: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        displayName: user.displayName,
        handle: user.handle,
        avatarUrl: user.avatarUrl,
        bio: user.bio,
        niches: [...user.niches],
        timezone: user.timezone,
        socialLinks: (await d.users.socialLinks(userId)).map(({ platform, url }) => ({
          platform,
          url,
        })),
        createdAt: user.createdAt.toISOString(),
      },
      notificationPreferences: preferencesFrom(await d.notifications.preferences(userId)).map(
        ({ type, inApp, email }) => ({ type, inApp, email }),
      ),
      memberships: await Promise.all(
        memberships.map(async (membership) => ({
          projectId: membership.projectId,
          projectTitle: projectTitle(membership.projectId),
          role: membership.role,
          roleTitle: await roleTitle(membership.projectId, membership.roleId),
          refCode: membership.refCode,
          showOnPage: membership.showOnPage,
          joinedAt: membership.joinedAt.toISOString(),
          leftAt: iso(membership.leftAt),
        })),
      ),
      applications: await Promise.all(
        [...applications].reverse().map(async (application) => ({
          id: application.id,
          projectId: application.projectId,
          projectTitle: projectTitle(application.projectId),
          roleTitle: await roleTitle(application.projectId, application.roleId),
          videoUrl: application.videoUrl,
          answers: application.answers,
          sampleLinks: [...application.sampleLinks],
          files: (await d.assets.applicationFiles(application.id)).map(({ file }) => ({
            name: file?.name ?? null,
            mediaType: file?.mediaType ?? null,
            size: file?.size ?? null,
          })),
          adultConfirmedAt: iso(application.adultConfirmedAt),
          status: application.status,
          declineMessage: application.declineMessage,
          createdAt: application.createdAt.toISOString(),
          decidedAt: iso(application.decidedAt),
        })),
      ),
      messages: messages.map((message) => ({
        id: message.id,
        projectId: message.projectId,
        projectTitle: projectTitle(message.projectId),
        channelId: message.channelId,
        body: message.body,
        via: message.via,
        createdAt: message.createdAt.toISOString(),
        editedAt: iso(message.editedAt),
      })),
      tasks: tasks.map((task) => ({
        id: task.id,
        projectId: task.projectId,
        projectTitle: projectTitle(task.projectId),
        number: task.number,
        title: task.title,
        description: task.description,
        kind: task.kind,
        status: task.status,
        priority: task.priority,
        labels: [...task.labels],
        dueDate: task.dueDate,
        doneAt: iso(task.doneAt),
        createdAt: task.createdAt.toISOString(),
      })),
      submissions: await Promise.all(
        submissions.map(async (submission) => ({
          id: submission.id,
          projectId: submission.projectId,
          projectTitle: projectTitle(submission.projectId),
          taskId: submission.taskId,
          deliverableKey: submission.deliverableKey,
          status: submission.status,
          revisions: (await d.submissions.revisions(submission.id)).map((revision) => ({
            number: revision.number,
            note: revision.note,
            links: [...revision.links],
            via: revision.via,
            submittedAt: revision.submittedAt.toISOString(),
          })),
          createdAt: submission.createdAt.toISOString(),
        })),
      ),
      settleUps: settleUps.map((settleUp) => ({
        id: settleUp.id,
        projectId: settleUp.projectId,
        projectTitle: projectTitle(settleUp.projectId),
        sourceKey: settleUp.sourceKey,
        month: settleUp.month,
        amountCents: settleUp.amountCents,
        currency: settleUp.currency,
        links: [...settleUp.links],
        note: settleUp.note,
        status: settleUp.status,
        declaredAt: settleUp.declaredAt.toISOString(),
        paidAt: iso(settleUp.paidAt),
        cancelledAt: iso(settleUp.cancelledAt),
      })),
      contributions: [...contributions].reverse().map((contribution) => ({
        id: contribution.id,
        projectId: contribution.projectId,
        projectTitle: projectTitle(contribution.projectId),
        costId: contribution.costId,
        amountCents: contribution.amountCents,
        currency: contribution.currency,
        status: contribution.status,
        paidAt: iso(contribution.paidAt),
        refundedAt: iso(contribution.refundedAt),
        createdAt: contribution.createdAt.toISOString(),
      })),
      earnings: await d.money.earningsOf(userId),
      transfers: [...transfers].reverse().map((transfer) => ({
        id: transfer.id,
        projectId: transfer.projectId,
        projectTitle: projectTitle(transfer.projectId),
        payoutId: transfer.payoutId,
        amountCents: transfer.amountCents,
        costRepaidCents: transfer.costRepaidCents,
        currency: transfer.currency,
        status: transfer.status,
        reversedCents: transfer.reversedCents,
        sentAt: iso(transfer.sentAt),
        createdAt: transfer.createdAt.toISOString(),
      })),
      credits: credits.map((credit) => ({
        id: credit.id,
        projectId: credit.projectId,
        projectTitle: credit.projectTitle,
        roleTitle: credit.roleTitle,
        releasedOn: credit.releasedOn,
        refCode: credit.refCode,
        hidden: credit.hidden,
      })),
      agentTokens: (await d.agentTokens.listForUser(userId)).map((token) => ({
        id: token.id,
        name: token.name,
        projectId: token.projectId,
        prefix: token.prefix,
        createdAt: token.createdAt.toISOString(),
        expiresAt: iso(token.expiresAt),
        lastUsedAt: iso(token.lastUsedAt),
        revokedAt: iso(token.revokedAt),
      })),
      securityEvents: [...securityEvents].reverse().map((event) => ({
        id: event.id,
        type: event.type,
        projectId: event.projectId,
        via: event.via,
        details: event.details,
        occurredAt: event.occurredAt.toISOString(),
      })),
    };
  }
}
