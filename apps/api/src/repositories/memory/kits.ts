import type { Agreement } from '../../domain/agreements.js';
import type { KitTemplate, MemberKit } from '../../domain/kits.js';
import type { Project } from '../../domain/projects.js';
import type { KitRepository, ReleaseCandidate } from '../kits.js';
import type { MemoryStore } from './store.js';
import { MemoryTable } from './table.js';

export const KIT_TEMPLATES = 'kit_templates';
export const MEMBER_KITS = 'member_kits';
export const RELEASE_REMINDERS = 'release_reminders';

/** A template, keyed by its project. */
type TemplateRow = KitTemplate & { readonly id: string };
/** A member's kit, keyed by their membership. */
type MemberKitRow = MemberKit & { readonly id: string };

interface ReminderRow {
  /** `<membershipId>:<releaseDate>`: one reminder per member and day. */
  readonly id: string;
  readonly projectId: string;
  readonly membershipId: string;
  readonly releaseDate: string;
  readonly remindedAt: Date;
}

function withoutId<T extends { readonly id: string }>({ id: _id, ...rest }: T): Omit<T, 'id'> {
  return rest;
}

export class MemoryKitRepository implements KitRepository {
  readonly #templates: MemoryTable<TemplateRow>;
  readonly #kits: MemoryTable<MemberKitRow>;
  readonly #reminders: MemoryTable<ReminderRow>;
  readonly #projects: MemoryTable<Project>;
  readonly #agreements: MemoryTable<Agreement>;

  constructor(store: MemoryStore) {
    this.#templates = new MemoryTable(store, KIT_TEMPLATES);
    this.#kits = new MemoryTable(store, MEMBER_KITS);
    this.#reminders = new MemoryTable(store, RELEASE_REMINDERS);
    this.#projects = new MemoryTable(store, 'projects');
    this.#agreements = new MemoryTable(store, 'agreements');
  }

  template(projectId: string): Promise<KitTemplate | null> {
    const row = this.#templates.get(projectId);
    return Promise.resolve(row === null ? null : withoutId(row));
  }

  saveTemplate(template: KitTemplate): Promise<void> {
    const row = { ...template, id: template.projectId };
    if (!this.#templates.update(row)) this.#templates.insert(row);
    return Promise.resolve();
  }

  memberKit(membershipId: string): Promise<MemberKit | null> {
    const row = this.#kits.get(membershipId);
    return Promise.resolve(row === null ? null : withoutId(row));
  }

  saveMemberKit(kit: MemberKit): Promise<void> {
    const row = { ...kit, id: kit.membershipId };
    if (!this.#kits.update(row)) this.#kits.insert(row);
    return Promise.resolve();
  }

  memberKits(projectId: string): Promise<MemberKit[]> {
    return Promise.resolve(
      this.#kits
        .all()
        .filter((kit) => kit.projectId === projectId)
        .map(withoutId),
    );
  }

  releaseCandidates(from: string, to: string): Promise<ReleaseCandidate[]> {
    const current = new Map<string, Agreement>();
    for (const agreement of this.#agreements.all()) {
      const known = current.get(agreement.projectId);
      if (known === undefined || known.version < agreement.version) {
        current.set(agreement.projectId, agreement);
      }
    }
    return Promise.resolve(
      this.#projects
        .all()
        .filter(({ status }) => status !== 'done')
        .flatMap(({ id, timezone }) => {
          const releaseDate = current.get(id)?.releaseDate ?? null;
          return releaseDate !== null && releaseDate >= from && releaseDate <= to
            ? [{ projectId: id, timezone, releaseDate }]
            : [];
        })
        .sort((a, b) => (a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0)),
    );
  }

  remind(projectId: string, membershipId: string, releaseDate: string, at: Date): Promise<boolean> {
    const id = `${membershipId}:${releaseDate}`;
    if (this.#reminders.get(id) !== null) return Promise.resolve(false);
    this.#reminders.insert({ id, projectId, membershipId, releaseDate, remindedAt: at });
    return Promise.resolve(true);
  }
}
