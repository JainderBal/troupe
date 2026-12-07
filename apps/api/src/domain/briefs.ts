import { MAX_MESSAGE_LENGTH } from './chat.js';
import type { TaskProposal } from './task-proposals.js';
import { type Task, taskRef } from './tasks.js';
import type { TermsProposal } from './terms.js';
import { cleanLine, textLength } from './text.js';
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

/** A brief as kept: its facts, the summary they were put in, and where it was posted. */
export interface Brief {
  readonly id: string;
  readonly projectId: string;
  readonly kind: BriefKind;
  /** The project's date it was written for. A project has at most one daily brief a day. */
  readonly day: string;
  /** Work done after this moment counted as done since the last brief. */
  readonly since: Date;
  readonly facts: BriefFacts;
  readonly summary: string;
  readonly writer: BriefWriterName;
  /** The model that wrote the summary; null for the template. */
  readonly model: string | null;
  /**
   * The project channel message it was posted as, an id like a proposal's source messages. Null
   * for a quiet daily brief: kept, so the day counts as done, but not posted.
   */
  readonly messageId: string | null;
  /** The owner who asked for it; null for a daily brief. */
  readonly requestedBy: string | null;
  readonly createdAt: Date;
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

/** Who put a brief into words: Troupe's template, or Claude when a key is set (#31). */
export const BRIEF_WRITERS = ['template', 'claude'] as const;
export type BriefWriterName = (typeof BRIEF_WRITERS)[number];

/** The longest summary a brief may lead with. */
export const MAX_BRIEF_SUMMARY_LENGTH = 600;
/** How much of a title, reason or name a brief shows. */
const TITLE_SHOWN = 80;
const REASON_SHOWN = 120;
const NAME_SHOWN = 40;
/** The people a brief names in one line before it counts the rest. */
const NAMES_SHOWN = 5;

/**
 * The summary a brief leads with when no model writes it, or the model's will not do. Every
 * number in it is one of the facts' totals, and it names nobody.
 */
export function templateSummary(facts: BriefFacts): string {
  const { done, inProgress, blocked, inReview, overdue, dueSoon, proposals, terms } = facts;
  const sentences = [
    done.total === 0
      ? 'No tasks were finished since the last brief.'
      : `${count(done.total, 'task')} ${done.total === 1 ? 'was' : 'were'} finished since the last brief.`,
  ];
  const board = [
    inProgress.total > 0 ? `${String(inProgress.total)} in progress` : '',
    blocked.total > 0 ? `${String(blocked.total)} blocked` : '',
    inReview.total > 0 ? `${String(inReview.total)} waiting for review` : '',
  ].filter((part) => part !== '');
  if (board.length > 0) sentences.push(`On the board: ${joinAnd(board)}.`);
  const dates = [
    overdue.total > 0 ? `${String(overdue.total)} overdue` : '',
    dueSoon.total > 0
      ? `${String(dueSoon.total)} due in the next ${String(DUE_SOON_DAYS)} days`
      : '',
  ].filter((part) => part !== '');
  if (dates.length > 0) sentences.push(`Dates: ${joinAnd(dates)}.`);
  if (proposals.total > 0) {
    sentences.push(
      `${count(proposals.total, 'proposed task')} ${proposals.total === 1 ? 'waits' : 'wait'} for a decision.`,
    );
  }
  if (terms !== null) {
    sentences.push(
      terms.waitingOn.length === 0
        ? `Terms version ${String(terms.version)} are open.`
        : `Terms version ${String(terms.version)} wait on ${count(terms.waitingOn.length, 'member')}.`,
    );
  }
  return sentences.join(' ');
}

/** A brief as it is posted: its kind, its facts, and the summary a writer gave it. */
export interface BriefContent {
  readonly kind: BriefKind;
  readonly facts: BriefFacts;
  readonly summary: string;
}

/**
 * The Markdown message a brief is posted as: a title with its date, the summary, then each list
 * with anything in it. What people wrote (titles, reasons, names) is cut short and escaped, so it
 * reads as text and never as a link or formatting. When a message would run too long, the lists
 * name fewer items and count the rest.
 */
export function renderBrief(content: BriefContent): string {
  for (let shown = BRIEF_LIST_LIMIT; shown > 0; shown -= 1) {
    const body = render(content, shown);
    if (textLength(body) <= MAX_MESSAGE_LENGTH) return body;
  }
  return render(content, 0);
}

function render({ kind, facts, summary }: BriefContent, shown: number): string {
  const task = (item: BriefTask, ...more: string[]): string =>
    [
      `${item.ref} ${userText(item.title, TITLE_SHOWN)}`,
      item.assignee === null ? '' : userText(item.assignee.name, NAME_SHOWN),
      ...more,
    ]
      .filter((part) => part !== '')
      .join(' · ');
  const due = (item: BriefTask): string =>
    item.dueDate === null ? '' : `due ${dateLabel(item.dueDate, false)}`;
  const sections = [
    section('Done', facts.done, shown, 'task', (item) => task(item)),
    section('In progress', facts.inProgress, shown, 'task', (item) => task(item, due(item))),
    section(
      'Blocked',
      facts.blocked,
      shown,
      'task',
      (item) => `${task(item)} — ${userText(item.reason, REASON_SHOWN)}`,
    ),
    section('Waiting for review', facts.inReview, shown, 'task', (item) => task(item)),
    section('Overdue', facts.overdue, shown, 'task', (item) => task(item, due(item))),
    section('Due soon', facts.dueSoon, shown, 'task', (item) => task(item, due(item))),
    section('Proposed tasks', facts.proposals, shown, 'proposal', (item) =>
      [
        userText(item.title, TITLE_SHOWN),
        item.proposedBy === null ? '' : `proposed by ${userText(item.proposedBy.name, NAME_SHOWN)}`,
      ]
        .filter((part) => part !== '')
        .join(' · '),
    ),
    facts.terms === null ? '' : termsSection(facts.terms, shown),
  ].filter((part) => part !== '');
  const title = `**${kind === 'daily' ? 'Daily brief' : 'Brief'} · ${dateLabel(facts.day, true)}**`;
  return [title, escapeMarkdown(cleanLine(summary)), ...sections].join('\n\n');
}

function section<T>(
  title: string,
  list: BriefList<T>,
  shown: number,
  noun: string,
  line: (item: T) => string,
): string {
  if (list.total === 0) return '';
  const items = list.items.slice(0, shown);
  const rest = list.total - items.length;
  const lines = items.map((item) => `- ${line(item)}`);
  if (items.length === 0) lines.push(`- ${count(list.total, noun)}`);
  else if (rest > 0) lines.push(`- and ${String(rest)} more`);
  return [`**${title}**`, ...lines].join('\n');
}

function termsSection(terms: BriefTerms, shown: number): string {
  const version = `Version ${String(terms.version)}`;
  if (terms.waitingOn.length === 0) return `**Terms**\n- ${version} is open.`;
  const names = shown === 0 ? [] : terms.waitingOn.slice(0, NAMES_SHOWN);
  const rest = terms.waitingOn.length - names.length;
  const named = names.map(({ name }) => userText(name, NAME_SHOWN));
  if (rest > 0) named.push(names.length === 0 ? count(rest, 'member') : count(rest, 'other'));
  return `**Terms**\n- ${version} waits on ${joinAnd(named)} to accept.`;
}

/** Text a person wrote, on one line, cut to `max` characters and escaped for Markdown. */
function userText(text: string, max: number): string {
  const line = cleanLine(text);
  return escapeMarkdown(
    textLength(line) > max
      ? `${[...line]
          .slice(0, max - 1)
          .join('')
          .trimEnd()}…`
      : line,
  );
}

/** Text with every character Markdown could act on escaped, so it shows as written. */
function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_[\]<>~|#!]/g, (character) => `\\${character}`);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** `2026-02-10` as `10 Feb`, or `Tue 10 Feb` with its weekday: the same in every locale. */
function dateLabel(day: string, weekday: boolean): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  const label = `${String(date.getUTCDate())} ${MONTHS[date.getUTCMonth()] ?? ''}`;
  return weekday ? `${WEEKDAYS[date.getUTCDay()] ?? ''} ${label}` : label;
}

function count(n: number, one: string): string {
  return `${String(n)} ${n === 1 ? one : `${one}s`}`;
}

function joinAnd(parts: readonly string[]): string {
  return parts.length <= 1
    ? parts.join('')
    : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`;
}

/** Why a summary a model wrote was turned down. */
export type SummaryProblem =
  'empty' | 'too_long' | 'link_or_mention' | 'unknown_task' | 'unknown_number';

export type SummaryCheck =
  | { readonly ok: true; readonly summary: string }
  | { readonly ok: false; readonly problem: SummaryProblem };

const TASK_REFS = /\bT-(\d+)\b/gi;
/** A link, a bare domain such as `example.com`, an email address or an @mention. */
const LINK_LIKE = /https?:|www\.|@|\b[a-z0-9-]+\.[a-z]{2,}\b/i;

/**
 * Checks a summary a model wrote against the facts it was given (#31), so that it only words
 * them: one plain paragraph of at most `MAX_BRIEF_SUMMARY_LENGTH` characters, with no link,
 * domain, address or mention; every task it names (`T-12`) one of the facts' tasks; and every
 * number in it one of the facts' totals, or one in the text of the facts. Anything else would be a
 * claim the facts do not make. The summary comes back on one line.
 */
export function checkSummary(summary: string, facts: BriefFacts): SummaryCheck {
  const text = cleanLine(summary);
  if (text === '') return { ok: false, problem: 'empty' };
  if (textLength(text) > MAX_BRIEF_SUMMARY_LENGTH) return { ok: false, problem: 'too_long' };
  if (LINK_LIKE.test(text)) return { ok: false, problem: 'link_or_mention' };

  const lists: readonly BriefList<BriefTask | BlockedTask>[] = [
    facts.done,
    facts.inProgress,
    facts.blocked,
    facts.inReview,
    facts.overdue,
    facts.dueSoon,
  ];
  const refs = new Set(lists.flatMap((list) => list.items.map(({ ref }) => ref.toUpperCase())));
  const named = [...text.matchAll(TASK_REFS)].map(([ref]) => ref.toUpperCase());
  if (named.some((ref) => !refs.has(ref))) return { ok: false, problem: 'unknown_task' };

  // What people wrote may hold numbers of its own ("Film 3 reels"), which a summary may quote.
  const written: string[] = [
    ...lists.flatMap((list) =>
      list.items.flatMap((item) => [
        item.title,
        item.assignee?.name ?? '',
        'reason' in item ? item.reason : '',
      ]),
    ),
    ...facts.proposals.items.flatMap((item) => [item.title, item.proposedBy?.name ?? '']),
    ...(facts.terms?.waitingOn.map(({ name }) => name) ?? []),
  ];
  const numbers = new Set<string>([
    String(DUE_SOON_DAYS),
    ...[...lists, facts.proposals].map(({ total }) => String(total)),
    ...(facts.terms === null
      ? []
      : [String(facts.terms.version), String(facts.terms.waitingOn.length)]),
    ...written.flatMap((words) =>
      (words.match(/\d+/g) ?? []).map((number) => String(Number(number))),
    ),
  ]);
  const used = text.replace(TASK_REFS, ' ').match(/\d+/g) ?? [];
  if (used.some((number) => !numbers.has(String(Number(number))))) {
    return { ok: false, problem: 'unknown_number' };
  }
  return { ok: true, summary: text };
}
