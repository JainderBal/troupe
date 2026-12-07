import type { TaskProposal } from './task-proposals.js';
import { type Task, taskRef } from './tasks.js';
import type { TermsProposal } from './terms.js';
import { addDays } from './timezones.js';

/**
 * The project agent's brief (#31): what got done, what is moving or stuck, what is due and what
 * waits on someone, posted in the project's channel by Troupe. A `daily` brief goes out each
 * morning; an owner can ask for an `on_demand` one. Its facts come from Troupe's own records,
 * never from a model: a writer only puts them into words. Nothing from anyone's lane goes in.
 */
export const BRIEF_KINDS = ['daily', 'on_demand'] as const;
export type BriefKind = (typeof BRIEF_KINDS)[number];

/** Items each list of a brief names; the rest are only counted. */
export const BRIEF_LIST_LIMIT = 5;
/** Days that "due soon" covers, today included. */
export const DUE_SOON_DAYS = 3;
/** How far back the first brief of a project looks for work done. */
export const FIRST_BRIEF_LOOKBACK_MS = 24 * 60 * 60_000;

/** Someone a brief names, by the name they had when it was written. */
export interface BriefPerson {
  readonly userId: string;
  readonly name: string;
}

export interface BriefTask {
  readonly taskId: string;
  /** `T-12` (#28). */
  readonly ref: string;
  readonly title: string;
  readonly assignee: BriefPerson | null;
  /** `YYYY-MM-DD`, in the project's time zone. */
  readonly dueDate: string | null;
}

export interface BlockedTask extends BriefTask {
  /** What it is waiting for. */
  readonly reason: string;
}

export interface BriefProposal {
  readonly proposalId: string;
  readonly title: string;
  /** Null once the person who proposed it is no longer a member. */
  readonly proposedBy: BriefPerson | null;
}

/** Terms proposed and not yet agreed (#16). */
export interface BriefTerms {
  readonly version: number;
  /** The members who have yet to accept them. */
  readonly waitingOn: readonly BriefPerson[];
}

/** One of a brief's lists: its first items (at most `BRIEF_LIST_LIMIT`) and how many in all. */
export interface BriefList<T> {
  readonly items: readonly T[];
  readonly total: number;
}

/** What a brief says, as plain data: stored with it, and all a writer is given. */
export interface BriefFacts {
  /** The project's date it was written for. */
  readonly day: string;
  /** Work done after this moment counts as done since the last brief (ISO 8601). */
  readonly since: string;
  readonly done: BriefList<BriefTask>;
  readonly inProgress: BriefList<BriefTask>;
  readonly blocked: BriefList<BlockedTask>;
  /** Submitted work waiting for its review (#33–#35). */
  readonly inReview: BriefList<BriefTask>;
  /** Open tasks due before `day`. */
  readonly overdue: BriefList<BriefTask>;
  /** Open tasks due in the `DUE_SOON_DAYS` from `day`. */
  readonly dueSoon: BriefList<BriefTask>;
  /** Tasks proposed by members' agents (#29), waiting for a decision. */
  readonly proposals: BriefList<BriefProposal>;
  readonly terms: BriefTerms | null;
}

/** What a brief's facts are gathered from: Troupe's records about one project, at one time. */
export interface BriefSources {
  /** The project's date now. */
  readonly day: string;
  readonly since: Date;
  /** The project's open tasks, and those done after `since`. */
  readonly tasks: readonly Task[];
  /** The names of the people the records mention, by id. */
  readonly people: ReadonlyMap<string, string>;
  /** The newest pending proposals, at least `BRIEF_LIST_LIMIT` of them when there are. */
  readonly proposals: readonly TaskProposal[];
  readonly pendingProposals: number;
  /** The project's open terms proposal, if any. */
  readonly terms: TermsProposal | null;
  /** The project's current members, in the order they joined. */
  readonly memberIds: readonly string[];
}

/** Builds a brief's facts. The same sources always give the same facts. */
export function briefFacts(sources: BriefSources): BriefFacts {
  const { day, since, tasks, people, proposals, pendingProposals, terms, memberIds } = sources;
  const person = (userId: string | null): BriefPerson | null => {
    const name = userId === null ? undefined : people.get(userId);
    return userId === null || name === undefined ? null : { userId, name };
  };
  const brief = (task: Task): BriefTask => ({
    taskId: task.id,
    ref: taskRef(task),
    title: task.title,
    assignee: person(task.assigneeId),
    dueDate: task.dueDate,
  });
  const open = tasks.filter((task) => task.status !== 'done');
  const inStatus = (status: Task['status']) =>
    open.filter((task) => task.status === status).sort(byNumber);
  const dueBy = (from: string | null, to: string) =>
    open
      .filter(
        (task) =>
          task.dueDate !== null && (from === null || task.dueDate >= from) && task.dueDate < to,
      )
      .sort((a, b) => compareText(a.dueDate ?? '', b.dueDate ?? '') || byNumber(a, b));

  const done = tasks
    .filter((task) => task.status === 'done' && task.doneAt !== null && task.doneAt > since)
    .sort((a, b) => (a.doneAt?.getTime() ?? 0) - (b.doneAt?.getTime() ?? 0) || byNumber(a, b));
  const shownProposals = proposals.slice(0, BRIEF_LIST_LIMIT).map((proposal) => ({
    proposalId: proposal.id,
    title: proposal.title,
    proposedBy: person(proposal.proposedBy),
  }));
  const accepted = new Set(terms?.acceptances.map(({ userId }) => userId));

  return {
    day,
    since: since.toISOString(),
    done: listOf(done.map(brief)),
    inProgress: listOf(inStatus('in_progress').map(brief)),
    blocked: listOf(
      inStatus('blocked').map((task) => ({ ...brief(task), reason: task.blockedReason ?? '' })),
    ),
    inReview: listOf(inStatus('in_review').map(brief)),
    overdue: listOf(dueBy(null, day).map(brief)),
    dueSoon: listOf(dueBy(day, addDays(day, DUE_SOON_DAYS)).map(brief)),
    proposals: {
      items: shownProposals,
      // Counted apart from the list: never fewer than it names.
      total: Math.max(pendingProposals, shownProposals.length),
    },
    terms:
      terms === null
        ? null
        : {
            version: terms.version,
            waitingOn: memberIds
              .filter((userId) => !accepted.has(userId))
              .map(person)
              .filter((found): found is BriefPerson => found !== null),
          },
  };
}

/** Whether there is nothing at all to tell: no work done, open, due or waiting on anyone. */
export function isQuiet(facts: BriefFacts): boolean {
  const lists = [
    facts.done,
    facts.inProgress,
    facts.blocked,
    facts.inReview,
    facts.overdue,
    facts.dueSoon,
    facts.proposals,
  ];
  return facts.terms === null && lists.every((list) => list.total === 0);
}

function listOf<T>(items: readonly T[]): BriefList<T> {
  return { items: items.slice(0, BRIEF_LIST_LIMIT), total: items.length };
}

function byNumber(a: Pick<Task, 'number'>, b: Pick<Task, 'number'>): number {
  return a.number - b.number;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
