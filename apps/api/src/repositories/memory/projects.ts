import type { Activity } from '../../domain/activity.js';
import type { AgentToolCall } from '../../domain/agent-calls.js';
import type { Agreement } from '../../domain/agreements.js';
import { Conflict, NotFound } from '../../domain/errors.js';
import type { Invitation } from '../../domain/invitations.js';
import type { Membership, Project } from '../../domain/projects.js';
import type { Task } from '../../domain/tasks.js';
import type { TermsProposal } from '../../domain/terms.js';
import type { User } from '../../domain/users.js';
import type {
  MemberListing,
  MemberProject,
  MemberProjectsQuery,
  MembershipRepository,
  ProjectRepository,
} from '../projects.js';
import { UnitOfWorkRequiredError } from '../unit-of-work.js';
import { AGENT_SESSIONS } from './agent-sessions.js';
import { AGENT_TOOL_CALLS } from './agent-tool-calls.js';
import { AGENT_REVIEW_REQUESTS, AGENT_REVIEWS } from './agent-reviews.js';
import { APPLICANT_NOTES } from './applicant-notes.js';
import { KIT_TEMPLATES, MEMBER_KITS, RELEASE_REMINDERS } from './kits.js';
import { APPLICATIONS } from './applications.js';
import { MemoryAssetTables } from './assets.js';
import { BRIEFS } from './briefs.js';
import { CONTRIBUTIONS } from './contributions.js';
import { COST_CHANGES } from './cost-changes.js';
import { COSTS } from './costs.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';
import { NOTES } from './notes.js';
import { PAGE_VISITORS, PAGE_VISITS } from './page-visits.js';
import { ROLES } from './roles.js';
import {
  REVIEW_POLICIES,
  SUBMISSION_ESCALATIONS,
  SUBMISSION_REVIEWS,
  SUBMISSION_REVISIONS,
  SUBMISSIONS,
} from './submissions.js';
import { TASK_PROPOSALS } from './task-proposals.js';
import { TASK_COUNTERS, type TaskCounter } from './tasks.js';
import type { MemoryUnitOfWork } from './unit-of-work.js';

function memberships(store: MemoryStore): MemoryTable<Membership> {
  return new MemoryTable(store, 'project_members');
}

function current(membership: Membership): boolean {
  return membership.leftAt === null;
}

/** A row of a table that belongs to a project, as far as deleting the project goes. */
interface ProjectRow {
  readonly id: string;
  /** Null for a notification about no project (#25). */
  readonly projectId: string | null;
}

/** Earliest joined first; ties (one instant) by id, as in Postgres. */
function byJoined(a: Membership, b: Membership): number {
  return a.joinedAt.getTime() - b.joinedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export class MemoryProjectRepository implements ProjectRepository {
  readonly #rows: MemoryTable<Project>;
  readonly #memberships: MemoryTable<Membership>;
  readonly #invitations: MemoryTable<Invitation>;
  readonly #proposals: MemoryTable<TermsProposal>;
  readonly #agreements: MemoryTable<Agreement>;
  readonly #activities: MemoryTable<Activity>;
  readonly #tasks: MemoryTable<Task>;
  readonly #taskCounters: MemoryTable<TaskCounter>;
  readonly #opsDetails: MemoryTable<ProjectRow>;
  readonly #checklistItems: MemoryTable<ProjectRow>;
  readonly #channels: MemoryTable<ProjectRow>;
  readonly #messages: MemoryTable<ProjectRow>;
  readonly #reads: MemoryTable<ProjectRow>;
  readonly #notifications: MemoryTable<ProjectRow>;
  readonly #agentTokens: MemoryTable<ProjectRow>;
  readonly #taskProposals: MemoryTable<ProjectRow>;
  readonly #notes: MemoryTable<ProjectRow>;
  readonly #agentSessions: MemoryTable<ProjectRow>;
  readonly #agentToolCalls: MemoryTable<AgentToolCall>;
  readonly #briefs: MemoryTable<ProjectRow>;
  readonly #roles: MemoryTable<ProjectRow>;
  readonly #applications: MemoryTable<ProjectRow>;
  readonly #applicantNotes: MemoryTable<ProjectRow>;
  readonly #pageVisits: MemoryTable<ProjectRow>;
  readonly #pageVisitors: MemoryTable<ProjectRow>;
  readonly #kitTemplates: MemoryTable<ProjectRow>;
  readonly #memberKits: MemoryTable<ProjectRow>;
  readonly #releaseReminders: MemoryTable<ProjectRow>;
  readonly #submissions: MemoryTable<ProjectRow>;
  readonly #submissionRevisions: MemoryTable<ProjectRow>;
  readonly #reviewPolicies: MemoryTable<ProjectRow>;
  readonly #submissionReviews: MemoryTable<ProjectRow>;
  readonly #submissionEscalations: MemoryTable<ProjectRow>;
  readonly #agentReviewRequests: MemoryTable<ProjectRow>;
  readonly #agentReviews: MemoryTable<ProjectRow>;
  readonly #costs: MemoryTable<ProjectRow>;
  readonly #contributions: MemoryTable<ProjectRow>;
  readonly #costChanges: MemoryTable<{ readonly id: string; readonly costId: string }>;
  readonly #assets: MemoryAssetTables;
  readonly #uow: MemoryUnitOfWork;

  constructor(store: MemoryStore, uow: MemoryUnitOfWork) {
    this.#rows = new MemoryTable(store, 'projects');
    this.#memberships = memberships(store);
    this.#invitations = new MemoryTable(store, 'invitations');
    this.#proposals = new MemoryTable(store, 'terms_proposals');
    this.#agreements = new MemoryTable(store, 'agreements');
    this.#activities = new MemoryTable(store, 'activities');
    this.#tasks = new MemoryTable(store, 'tasks');
    this.#taskCounters = new MemoryTable(store, TASK_COUNTERS);
    this.#opsDetails = new MemoryTable(store, 'ops_details');
    this.#checklistItems = new MemoryTable(store, 'checklist_items');
    this.#channels = new MemoryTable(store, 'channels');
    this.#messages = new MemoryTable(store, 'messages');
    this.#reads = new MemoryTable(store, 'channel_reads');
    this.#notifications = new MemoryTable(store, 'notifications');
    this.#agentTokens = new MemoryTable(store, 'agent_tokens');
    this.#taskProposals = new MemoryTable(store, TASK_PROPOSALS);
    this.#notes = new MemoryTable(store, NOTES);
    this.#agentSessions = new MemoryTable(store, AGENT_SESSIONS);
    this.#agentToolCalls = new MemoryTable(store, AGENT_TOOL_CALLS);
    this.#briefs = new MemoryTable(store, BRIEFS);
    this.#roles = new MemoryTable(store, ROLES);
    this.#applications = new MemoryTable(store, APPLICATIONS);
    this.#applicantNotes = new MemoryTable(store, APPLICANT_NOTES);
    this.#pageVisits = new MemoryTable(store, PAGE_VISITS);
    this.#pageVisitors = new MemoryTable(store, PAGE_VISITORS);
    this.#kitTemplates = new MemoryTable(store, KIT_TEMPLATES);
    this.#memberKits = new MemoryTable(store, MEMBER_KITS);
    this.#releaseReminders = new MemoryTable(store, RELEASE_REMINDERS);
    this.#submissions = new MemoryTable(store, SUBMISSIONS);
    this.#submissionRevisions = new MemoryTable(store, SUBMISSION_REVISIONS);
    this.#reviewPolicies = new MemoryTable(store, REVIEW_POLICIES);
    this.#submissionReviews = new MemoryTable(store, SUBMISSION_REVIEWS);
    this.#submissionEscalations = new MemoryTable(store, SUBMISSION_ESCALATIONS);
    this.#agentReviewRequests = new MemoryTable(store, AGENT_REVIEW_REQUESTS);
    this.#agentReviews = new MemoryTable(store, AGENT_REVIEWS);
    this.#costs = new MemoryTable(store, COSTS);
    this.#contributions = new MemoryTable(store, CONTRIBUTIONS);
    this.#costChanges = new MemoryTable(store, COST_CHANGES);
    this.#assets = new MemoryAssetTables(store);
    this.#uow = uow;
  }

  insert(project: Project): Promise<void> {
    this.#rows.insert(project);
    return Promise.resolve();
  }

  get(id: string): Promise<Project | null> {
    return Promise.resolve(this.#rows.get(id));
  }

  getMany(ids: readonly string[]): Promise<Project[]> {
    return Promise.resolve(
      [...new Set(ids)].flatMap((id) => {
        const project = this.#rows.get(id);
        return project === null ? [] : [project];
      }),
    );
  }

  getByPageToken(token: string): Promise<Project | null> {
    return Promise.resolve(this.#rows.all().find((project) => project.pageToken === token) ?? null);
  }

  getForUpdate(id: string): Promise<Project | null> {
    // Units run one at a time, so holding the unit is holding the lock.
    if (!this.#uow.isActive()) return Promise.reject(new UnitOfWorkRequiredError('getForUpdate'));
    return this.get(id);
  }

  update(project: Project): Promise<void> {
    if (this.#rows.update(project)) return Promise.resolve();
    return Promise.reject(new NotFound('project_not_found', 'Project not found.'));
  }

  delete(id: string): Promise<void> {
    // What Postgres cascades: the project's memberships, invitations, terms, agreements,
    // activity, tasks (and its task counter) with their ops details, checklists, notes, agent
    // sessions and the proposals they came from, its chat and read markers, its files and links
    // (their stored objects discarded), the notifications about it, the agent tokens limited to
    // it, its briefs, its roles and the applications to them (their files with the rest, and the
    // owners' notes on them), its page's visits and visitors, and its kit: the template, each
    // member's own and release day's reminders, its submissions with their revisions and its
    // review policy, and its shared costs with the contributions asked for them and their
    // histories (#42, #43, #44).
    // Only a forming project can be deleted, and it has no costs yet; this keeps the store
    // honest all the same.
    this.#assets.removeProject(id);
    this.#taskCounters.delete(id);
    const costIds = new Set(
      this.#costs
        .all()
        .filter((cost) => cost.projectId === id)
        .map((cost) => cost.id),
    );
    for (const change of this.#costChanges.all()) {
      if (costIds.has(change.costId)) this.#costChanges.delete(change.id);
    }
    for (const table of [
      this.#memberships,
      this.#invitations,
      this.#proposals,
      this.#agreements,
      this.#activities,
      this.#tasks,
      this.#opsDetails,
      this.#checklistItems,
      this.#channels,
      this.#messages,
      this.#reads,
      this.#notifications,
      this.#agentTokens,
      this.#taskProposals,
      this.#notes,
      this.#agentSessions,
      this.#briefs,
      this.#roles,
      this.#applications,
      this.#applicantNotes,
      this.#pageVisits,
      this.#pageVisitors,
      this.#kitTemplates,
      this.#memberKits,
      this.#releaseReminders,
      this.#submissions,
      this.#submissionRevisions,
      this.#reviewPolicies,
      this.#submissionReviews,
      this.#submissionEscalations,
      this.#agentReviewRequests,
      this.#agentReviews,
      this.#costs,
      this.#contributions,
    ]) {
      for (const row of table.all()) {
        if (row.projectId !== id) continue;
        // A token limited to the project takes its calls (#27) with it.
        if (table === this.#agentTokens) {
          for (const call of this.#agentToolCalls.all()) {
            if (call.tokenId === row.id) this.#agentToolCalls.delete(call.id);
          }
        }
        table.delete(row.id);
      }
    }
    this.#rows.delete(id);
    return Promise.resolve();
  }

  listForMember(userId: string, query: MemberProjectsQuery): Promise<MemberProject[]> {
    const roles = new Map(
      this.#memberships
        .all()
        .filter((membership) => membership.userId === userId && current(membership))
        .map((membership) => [membership.projectId, membership.role]),
    );
    const rows = this.#rows
      .all()
      .flatMap((project) => {
        const role = roles.get(project.id);
        return role === undefined ? [] : [{ project, role }];
      })
      .filter(({ project }) => query.status === null || project.status === query.status)
      .filter(({ project }) => query.after === null || project.id < query.after)
      .sort((a, b) => (a.project.id < b.project.id ? 1 : -1));
    return Promise.resolve(rows.slice(0, query.limit + 1));
  }
}

export class MemoryMembershipRepository implements MembershipRepository {
  readonly #rows: MemoryTable<Membership>;
  readonly #users: MemoryTable<User>;

  constructor(store: MemoryStore) {
    this.#rows = memberships(store);
    this.#users = new MemoryTable(store, 'users');
  }

  insert(membership: Membership): Promise<void> {
    const taken = this.#rows
      .all()
      .some(
        (other) => other.projectId === membership.projectId && other.userId === membership.userId,
      );
    if (taken) {
      return Promise.reject(
        new Conflict('membership_exists', 'This user is already a member of the project.'),
      );
    }
    if (this.#rows.all().some((other) => other.refCode === membership.refCode)) {
      return Promise.reject(new Error(`Referral code ${membership.refCode} is already in use.`));
    }
    this.#rows.insert(membership);
    return Promise.resolve();
  }

  get(projectId: string, userId: string): Promise<Membership | null> {
    return Promise.resolve(
      this.#current(projectId).find((membership) => membership.userId === userId) ?? null,
    );
  }

  getIncludingEnded(projectId: string, userId: string): Promise<Membership | null> {
    return Promise.resolve(
      this.#rows
        .all()
        .find((membership) => membership.projectId === projectId && membership.userId === userId) ??
        null,
    );
  }

  getById(projectId: string, membershipId: string): Promise<Membership | null> {
    return Promise.resolve(
      this.#current(projectId).find((membership) => membership.id === membershipId) ?? null,
    );
  }

  getByRefCode(projectId: string, refCode: string): Promise<Membership | null> {
    return Promise.resolve(
      this.#current(projectId).find((membership) => membership.refCode === refCode) ?? null,
    );
  }

  update(membership: Membership): Promise<void> {
    if (this.#rows.update(membership)) return Promise.resolve();
    return Promise.reject(new NotFound('member_not_found', 'Member not found.'));
  }

  count(projectId: string): Promise<number> {
    return Promise.resolve(this.#current(projectId).length);
  }

  countOwners(projectId: string): Promise<number> {
    return Promise.resolve(
      this.#current(projectId).filter((membership) => membership.role === 'owner').length,
    );
  }

  list(projectId: string): Promise<MemberListing[]> {
    return Promise.resolve(
      this.#current(projectId)
        .sort(byJoined)
        .map((membership) => {
          const user = this.#users.get(membership.userId);
          if (user === null) throw new Error(`Member ${membership.id} has no user.`);
          return { membership, user };
        }),
    );
  }

  listForUser(userId: string): Promise<Membership[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((membership) => membership.userId === userId && current(membership))
        .sort((a, b) => (a.projectId < b.projectId ? -1 : 1)),
    );
  }

  historyOf(userId: string): Promise<Membership[]> {
    return Promise.resolve(
      this.#rows
        .all()
        .filter((membership) => membership.userId === userId)
        .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || (a.id < b.id ? -1 : 1)),
    );
  }

  shareProject(userId: string, otherUserId: string): Promise<boolean> {
    const rows = this.#rows.all().filter(current);
    const mine = new Set(rows.filter((row) => row.userId === userId).map((row) => row.projectId));
    return Promise.resolve(
      rows.some((row) => row.userId === otherUserId && mine.has(row.projectId)),
    );
  }

  #current(projectId: string): Membership[] {
    return this.#rows
      .all()
      .filter((membership) => membership.projectId === projectId && current(membership));
  }
}
