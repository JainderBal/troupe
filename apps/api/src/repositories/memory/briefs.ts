import type { Brief } from '../../domain/briefs.js';
import type { TimePosition } from '../../domain/pagination.js';
import type { Project } from '../../domain/projects.js';
import {
  type BriefQuery,
  type BriefRepository,
  briefNotFound,
  type DailyBriefCandidate,
  newestBriefsFirst,
} from '../briefs.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export const BRIEFS = 'briefs';

function olderThan(brief: Brief, position: TimePosition): boolean {
  const time = brief.createdAt.getTime() - position.createdAt.getTime();
  return time < 0 || (time === 0 && brief.id < position.id);
}

export class MemoryBriefRepository implements BriefRepository {
  readonly #rows: MemoryTable<Brief>;
  readonly #projects: MemoryTable<Project>;

  constructor(store: MemoryStore) {
    this.#rows = new MemoryTable(store, BRIEFS);
    this.#projects = new MemoryTable(store, 'projects');
  }

  insert(brief: Brief): Promise<boolean> {
    const written = this.#rows
      .all()
      .some(
        (row) =>
          row.id === brief.id ||
          (brief.kind === 'daily' &&
            row.kind === 'daily' &&
            row.projectId === brief.projectId &&
            row.day === brief.day),
      );
    if (!written) this.#rows.insert(brief);
    return Promise.resolve(!written);
  }

  setMessage(projectId: string, id: string, messageId: string): Promise<void> {
    const brief = this.#rows.get(id);
    if (brief?.projectId !== projectId) return Promise.reject(briefNotFound());
    this.#rows.update({ ...brief, messageId });
    return Promise.resolve();
  }

  get(projectId: string, id: string): Promise<Brief | null> {
    const brief = this.#rows.get(id);
    return Promise.resolve(brief?.projectId === projectId ? brief : null);
  }

  findDaily(projectId: string, day: string): Promise<Brief | null> {
    return Promise.resolve(
      this.#ofProject(projectId).find((brief) => brief.kind === 'daily' && brief.day === day) ??
        null,
    );
  }

  latest(projectId: string): Promise<Brief | null> {
    return Promise.resolve(this.#ofProject(projectId)[0] ?? null);
  }

  list(projectId: string, query: BriefQuery): Promise<Brief[]> {
    const { before, limit } = query;
    return Promise.resolve(
      this.#ofProject(projectId)
        .filter((brief) => before === null || olderThan(brief, before))
        .slice(0, limit + 1),
    );
  }

  listDailyCandidates(): Promise<DailyBriefCandidate[]> {
    const lastDays = new Map<string, string>();
    for (const brief of this.#rows.all()) {
      const last = lastDays.get(brief.projectId);
      if (brief.kind === 'daily' && (last === undefined || brief.day > last)) {
        lastDays.set(brief.projectId, brief.day);
      }
    }
    return Promise.resolve(
      this.#projects
        .all()
        .filter((project) => project.status === 'forming' || project.status === 'active')
        .map((project) => ({
          projectId: project.id,
          timezone: project.timezone,
          lastDailyDay: lastDays.get(project.id) ?? null,
        })),
    );
  }

  /** The project's briefs, newest first. */
  #ofProject(projectId: string): Brief[] {
    return this.#rows
      .all()
      .filter((brief) => brief.projectId === projectId)
      .sort(newestBriefsFirst);
  }
}
