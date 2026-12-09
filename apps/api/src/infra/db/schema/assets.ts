import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AssetKind, AssetScope, AssetStatus, MediaType } from '../../../domain/assets.js';
import type { ActorChannel } from '../../../domain/users.js';
import { applications } from './applications.js';
import { projects } from './projects.js';
import { tasks } from './tasks.js';
import { users } from './users.js';

/**
 * Files and links (#24), going with their project. A file names the object storage keeps it as,
 * which never outlives it: whenever a file's row goes (deleted, expired unfinished, or with its
 * project), the trigger `assets_discard_object` puts its key in `discarded_objects`, and the
 * cleanup job deletes the object.
 *
 * Files sent with an application (#93) are rows here too, in the `application` scope: an
 * applicant's, never the project's, and going with their application once they are in one.
 */
export const assets = pgTable(
  'assets',
  {
    id: uuid().primaryKey(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    scope: text().$type<AssetScope>().notNull().default('project'),
    /** Application files: the application they went in with, once they did. */
    applicationId: uuid().references(() => applications.id, { onDelete: 'cascade' }),
    kind: text().$type<AssetKind>().notNull(),
    status: text().$type<AssetStatus>().notNull(),
    title: text().notNull(),
    /** Files: the name it downloads as. */
    fileName: text(),
    mediaType: text().$type<MediaType>(),
    /** Files: in bytes. */
    size: bigint({ mode: 'number' }),
    /** Files: where storage keeps it. */
    storageKey: text(),
    /** Links: where it points. */
    url: text(),
    addedBy: uuid()
      .notNull()
      .references(() => users.id),
    via: text().$type<ActorChannel>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    /** Pending uploads: when the cleanup job removes it. */
    expiresAt: timestamp({ withTimezone: true }),
    /** Ready assets: when it joined the project's files and links. */
    addedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    // Leads with the project, for the cascade from it and the storage a project uses.
    unique('assets_scope_key').on(table.projectId, table.id),
    unique('assets_storage_key').on(table.storageKey),
    // A project's files and links, the most recently added first: read backwards.
    index('assets_added_idx')
      .on(table.projectId, table.addedAt, table.id)
      .where(sql`${table.status} = 'ready'`),
    // An application's files, and the cascade from it.
    index('assets_application_idx').on(table.applicationId),
    // Application files that never went in an application, for the cleanup job.
    index('assets_unused_application_idx')
      .on(table.createdAt)
      .where(sql`${table.scope} = 'application' and ${table.applicationId} is null`),
    // Uploads nobody completed, for the cleanup job.
    index('assets_expires_at_idx')
      .on(table.expiresAt)
      .where(sql`${table.status} = 'pending'`),
    check('assets_kind_check', sql`${table.kind} in ('file', 'link')`),
    check(
      'assets_scope_check',
      sql`${table.scope} = 'project' and ${table.applicationId} is null or ${table.scope} = 'application' and ${table.kind} = 'file'`,
    ),
    check('assets_via_check', sql`${table.via} in ('web', 'claude_code')`),
    check(
      'assets_shape_check',
      sql`case when ${table.kind} = 'file' then ${table.fileName} is not null and ${table.mediaType} is not null and ${table.size} > 0 and ${table.storageKey} is not null and ${table.url} is null else ${table.fileName} is null and ${table.mediaType} is null and ${table.size} is null and ${table.storageKey} is null and ${table.url} is not null and ${table.status} = 'ready' end`,
    ),
    check(
      'assets_status_check',
      sql`(${table.status} = 'pending' and ${table.expiresAt} is not null and ${table.addedAt} is null) or (${table.status} = 'ready' and ${table.expiresAt} is null and ${table.addedAt} is not null)`,
    ),
  ],
);

/**
 * Files and links attached to tasks (#24), going with either. The service keeps both in the same
 * project.
 */
export const taskAttachments = pgTable(
  'task_attachments',
  {
    taskId: uuid()
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    assetId: uuid()
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    attachedBy: uuid()
      .notNull()
      .references(() => users.id),
    attachedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.assetId] }),
    index('task_attachments_asset_id_idx').on(table.assetId),
  ],
);

/**
 * Stored objects whose files are gone, waiting for the cleanup job to delete them from storage.
 * Filled by the trigger on `assets`, so no way of deleting a file leaves its object behind.
 */
export const discardedObjects = pgTable(
  'discarded_objects',
  {
    key: text().primaryKey(),
    discardedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [index('discarded_objects_discarded_at_idx').on(table.discardedAt)],
);
