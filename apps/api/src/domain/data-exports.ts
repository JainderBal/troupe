import { Gone, InvalidState, NotFound } from './errors.js';

/**
 * Exports of a person's own data (#58). Asked for in the app, built by a job into one JSON archive
 * kept in Postgres (Troupe keeps no files), downloaded with the person's own session, and deleted
 * a week after it is ready. The email that says it is ready carries no link to the file, so a
 * forwarded or leaked email gives nothing away.
 */
export const DATA_EXPORT_STATUSES = ['pending', 'ready'] as const;
export type DataExportStatus = (typeof DATA_EXPORT_STATUSES)[number];

/** How an export looks to its person: as stored, or failed or expired by now. */
export const DATA_EXPORT_STATES = ['pending', 'ready', 'failed', 'expired'] as const;
export type DataExportState = (typeof DATA_EXPORT_STATES)[number];

export interface DataExport {
  readonly id: string;
  readonly userId: string;
  readonly status: DataExportStatus;
  /** The archive's size in bytes, once it is ready. */
  readonly bytes: number | null;
  readonly createdAt: Date;
  readonly readyAt: Date | null;
  /** When it goes: `DATA_EXPORT_TTL_MS` after it is ready. */
  readonly expiresAt: Date | null;
}

/** How long a ready export can be downloaded before it is deleted. */
export const DATA_EXPORT_TTL_MS = 7 * 24 * 60 * 60_000;

/**
 * A pending export older than this has failed: its job gave up long before (#58). It no longer
 * stops a new one, and the next sweep deletes it.
 */
export const DATA_EXPORT_STALE_MS = 60 * 60_000;

/** The archive's format, named in the archive itself. */
export const DATA_EXPORT_FORMAT = 'troupe-export/1';

export function pendingExport(id: string, userId: string, at: Date): DataExport {
  return {
    id,
    userId,
    status: 'pending',
    bytes: null,
    createdAt: at,
    readyAt: null,
    expiresAt: null,
  };
}

/** The export once its archive of `bytes` is kept, ready for a week. */
export function readyExport(pending: DataExport, bytes: number, at: Date): DataExport {
  return {
    ...pending,
    status: 'ready',
    bytes,
    readyAt: at,
    expiresAt: new Date(at.getTime() + DATA_EXPORT_TTL_MS),
  };
}

export function stateOf(dataExport: DataExport, now: Date): DataExportState {
  if (dataExport.status === 'ready') {
    return dataExport.expiresAt!.getTime() <= now.getTime() ? 'expired' : 'ready';
  }
  return now.getTime() - dataExport.createdAt.getTime() >= DATA_EXPORT_STALE_MS
    ? 'failed'
    : 'pending';
}

/**
 * Checks that the person may ask for another export: none of theirs is still being built.
 *
 * @throws InvalidState `data_export_in_progress`
 */
export function assertNoneInProgress(exports: readonly DataExport[], now: Date): void {
  if (exports.some((one) => stateOf(one, now) === 'pending')) {
    throw new InvalidState(
      'data_export_in_progress',
      'Your last export is still being made. It is ready in a few minutes.',
    );
  }
}

/**
 * Checks that an export can be downloaded now.
 *
 * @throws InvalidState `data_export_not_ready` while it is made, or `data_export_failed`
 * @throws Gone `data_export_expired` once its week is over
 */
export function assertDownloadable(dataExport: DataExport, now: Date): void {
  switch (stateOf(dataExport, now)) {
    case 'ready':
      return;
    case 'pending':
      throw new InvalidState(
        'data_export_not_ready',
        'The export is still being made. Try again in a few minutes.',
      );
    case 'failed':
      throw new InvalidState(
        'data_export_failed',
        'The export could not be made. Ask for a new one.',
      );
    case 'expired':
      throw new Gone('data_export_expired', 'The export has expired. Ask for a new one.');
  }
}

export function dataExportNotFound(): NotFound {
  return new NotFound('data_export_not_found', 'Data export not found.');
}
