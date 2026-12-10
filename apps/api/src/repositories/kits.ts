import type { KitTemplate, MemberKit } from '../domain/kits.js';

/** A project whose agreement in force names a release date: a candidate for its reminder. */
export interface ReleaseCandidate {
  readonly projectId: string;
  readonly timezone: string;
  /** `YYYY-MM-DD`, in the project's time zone. */
  readonly releaseDate: string;
}

/**
 * The pitch and release kit (#52): each project's template once its owners write one, each
 * member's own kit once they change it, and who was reminded of release day. A template or a kit
 * with no row is the one everyone starts with.
 */
export interface KitRepository {
  /** The project's template, or null while it is Troupe's own. */
  template(projectId: string): Promise<KitTemplate | null>;
  /** Writes the template, the first time or again. Callers hold the project's lock. */
  saveTemplate(template: KitTemplate): Promise<void>;
  /** A member's own kit, or null while they have changed nothing. */
  memberKit(membershipId: string): Promise<MemberKit | null>;
  /** Writes a member's kit, the first time or again. Callers hold the project's lock. */
  saveMemberKit(kit: MemberKit): Promise<void>;
  /** The project's members' kits that have a row, in no order. */
  memberKits(projectId: string): Promise<MemberKit[]>;
  /**
   * Projects not done whose agreement in force releases on a day from `from` to `to`
   * (`YYYY-MM-DD`, both included), in project id order.
   */
  releaseCandidates(from: string, to: string): Promise<ReleaseCandidate[]>;
  /**
   * Notes that a member was reminded of a release day, unless they were already: of two sweeps at
   * once, one reminds them.
   *
   * @returns whether this call noted it
   */
  remind(projectId: string, membershipId: string, releaseDate: string, at: Date): Promise<boolean>;
}
