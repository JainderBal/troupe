import type { DataExport } from '../domain/data-exports.js';

/** Exports of people's own data (#58), each with its archive once it is ready. */
export interface DataExportRepository {
  insert(dataExport: DataExport): Promise<void>;
  /** One of the person's exports; null for anyone else's too. */
  get(userId: string, id: string): Promise<DataExport | null>;
  /** An export by its id alone, for the job that builds it. */
  getById(id: string): Promise<DataExport | null>;
  /** The person's exports, newest first. */
  listOf(userId: string): Promise<DataExport[]>;
  /**
   * Saves a pending export as ready (`readyExport`) with its archive, a JSON document. False when
   * it is no longer pending, so a second run of its job changes nothing.
   */
  saveArchive(dataExport: DataExport, archive: string): Promise<boolean>;
  /** The archive of a ready export, as kept; null when there is none. */
  archive(id: string): Promise<string | null>;
  /** Deletes the person's exports, archives too, and returns how many. */
  deleteOf(userId: string): Promise<number>;
  /**
   * Deletes the exports that expired by `now`, and those still pending that were asked for before
   * `staleBefore` (failed), and returns how many.
   */
  purge(now: Date, staleBefore: Date): Promise<number>;
}
