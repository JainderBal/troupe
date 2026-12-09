import { sql } from 'drizzle-orm';
import { check, date, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { TaskProposalStatus } from '../../../domain/task-proposals.js';
import type { TaskKind } from '../../../domain/tasks.js';
import type { ActorChannel } from '../../../domain/users.js';
import { versionColumn } from '../columns.js';
import { projects } from './projects.js';
import { tasks } from './tasks.js';
import { users } from './users.js';

/**
 * Task proposals (#29): work someone's Claude Code suggests from the chat, waiting for a person
 * to accept it into a task or reject it. A decision is made once: it names who made it and
 * when, and an accepted proposal its task while the task lasts. The messages it came from are
 * ids, like a message's mentions: a message deleted since is simply gone from it.
 */
export const taskProposals = pgTable(
  'task_proposals',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    description: text(),
    kind: text().$type<TaskKind>().notNull(),
    suggestedAssigneeId: uuid().references(() => users.id),
    dueDate: date({ mode: 'string' }),
    sourceMessageIds: uuid().array().notNull(),
    status: text().$type<TaskProposalStatus>().notNull(),
    proposedBy: uuid()
      .notNull()
      .references(() => users.id),
    via: text().$type<ActorChannel>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    decidedBy: uuid().references(() => users.id),
    decidedAt: timestamp({ withTimezone: true }),
    /** The task accepting it made: null once that task is deleted. */
    taskId: uuid().references(() => tasks.id, { onDelete: 'set null' }),
    rejectReason: text(),
    version: versionColumn(),
  },
  (table) => [
    // A project's proposals in one state, newest first, read backwards.
    index('task_proposals_project_idx').on(
      table.projectId,
      table.status,
      table.createdAt,
      table.id,
    ),
    // What a deleted task's proposal lets go of.
    index('task_proposals_task_idx').on(table.taskId),
    check('task_proposals_kind_check', sql`${table.kind} in ('work', 'ops')`),
    check('task_proposals_via_check', sql`${table.via} in ('web', 'claude_code')`),
    check(
      'task_proposals_status_check',
      sql`(${table.status} = 'pending' and ${table.decidedBy} is null and ${table.decidedAt} is null and ${table.taskId} is null and ${table.rejectReason} is null)
        or (${table.status} = 'accepted' and ${table.decidedBy} is not null and ${table.decidedAt} is not null and ${table.rejectReason} is null)
        or (${table.status} = 'rejected' and ${table.decidedBy} is not null and ${table.decidedAt} is not null and ${table.taskId} is null)`,
    ),
    check('task_proposals_title_check', sql`${table.title} <> ''`),
    check('task_proposals_sources_check', sql`cardinality(${table.sourceMessageIds}) <= 20`),
    check('task_proposals_version_check', sql`${table.version} >= 1`),
  ],
);

/**
 * Notes on tasks (#29): what someone, or their Claude Code, left for the next person on the
 * task. Added, never changed; they go with their task.
 */
export const taskNotes = pgTable(
  'task_notes',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid()
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    authorId: uuid()
      .notNull()
      .references(() => users.id),
    body: text().notNull(),
    via: text().$type<ActorChannel>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    // A task's notes, newest first, read backwards.
    index('task_notes_task_idx').on(table.taskId, table.createdAt, table.id),
    // What a deleted project takes with it.
    index('task_notes_project_idx').on(table.projectId),
    check('task_notes_via_check', sql`${table.via} in ('web', 'claude_code')`),
    check('task_notes_body_check', sql`${table.body} <> ''`),
  ],
);
