import { and, asc, desc, eq, gte, lte, ne } from 'drizzle-orm';
import type { KitTemplate, MemberKit } from '../../domain/kits.js';
import type { KitRepository, ReleaseCandidate } from '../../repositories/kits.js';
import { agreements } from './schema/agreements.js';
import { kitTemplates, memberKits, releaseReminders } from './schema/kits.js';
import { projects } from './schema/projects.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

export class PostgresKitRepository implements KitRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async template(projectId: string): Promise<KitTemplate | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(kitTemplates)
      .where(eq(kitTemplates.projectId, projectId));
    return row ?? null;
  }

  async saveTemplate(template: KitTemplate): Promise<void> {
    const { updatedBy, updatedAt } = template;
    if (updatedBy === null || updatedAt === null) {
      throw new Error("Troupe's own kit template is never stored.");
    }
    const { projectId: _projectId, ...changes } = { ...template, updatedBy, updatedAt };
    await this.#uow
      .executor()
      .insert(kitTemplates)
      .values({ ...template, updatedBy, updatedAt })
      .onConflictDoUpdate({ target: kitTemplates.projectId, set: changes });
  }

  async memberKit(membershipId: string): Promise<MemberKit | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(memberKits)
      .where(eq(memberKits.membershipId, membershipId));
    return row ?? null;
  }

  async saveMemberKit(kit: MemberKit): Promise<void> {
    const { membershipId: _membershipId, projectId: _projectId, ...changes } = kit;
    await this.#uow
      .executor()
      .insert(memberKits)
      .values(kit)
      .onConflictDoUpdate({ target: memberKits.membershipId, set: changes });
  }

  memberKits(projectId: string): Promise<MemberKit[]> {
    return this.#uow
      .executor()
      .select()
      .from(memberKits)
      .where(eq(memberKits.projectId, projectId));
  }

  async releaseCandidates(from: string, to: string): Promise<ReleaseCandidate[]> {
    const db = this.#uow.executor();
    // Each project's agreement in force: its latest version.
    const current = db
      .selectDistinctOn([agreements.projectId], {
        projectId: agreements.projectId,
        releaseDate: agreements.releaseDate,
      })
      .from(agreements)
      .orderBy(agreements.projectId, desc(agreements.version))
      .as('current');
    const rows = await db
      .select({
        projectId: projects.id,
        timezone: projects.timezone,
        releaseDate: current.releaseDate,
      })
      .from(current)
      .innerJoin(projects, eq(projects.id, current.projectId))
      .where(
        and(
          ne(projects.status, 'done'),
          gte(current.releaseDate, from),
          lte(current.releaseDate, to),
        ),
      )
      .orderBy(asc(projects.id));
    return rows.flatMap(({ releaseDate, ...rest }) =>
      releaseDate === null ? [] : [{ ...rest, releaseDate }],
    );
  }

  async remind(
    projectId: string,
    membershipId: string,
    releaseDate: string,
    at: Date,
  ): Promise<boolean> {
    const inserted = await this.#uow
      .executor()
      .insert(releaseReminders)
      .values({ membershipId, releaseDate, projectId, remindedAt: at })
      .onConflictDoNothing()
      .returning({ membershipId: releaseReminders.membershipId });
    return inserted.length > 0;
  }
}
