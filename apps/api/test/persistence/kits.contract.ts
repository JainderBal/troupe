import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Agreement } from '../../src/domain/agreements.js';
import { DEFAULT_KIT_TEXTS, type KitTemplate, type MemberKit } from '../../src/domain/kits.js';
import type { ProjectStatus, Role } from '../../src/domain/projects.js';
import type { TermsProposal } from '../../src/domain/terms.js';
import type { AgreementRepository } from '../../src/repositories/agreements.js';
import type { KitRepository } from '../../src/repositories/kits.js';
import type { MembershipRepository, ProjectRepository } from '../../src/repositories/projects.js';
import type { TermsRepository } from '../../src/repositories/terms.js';
import type { UnitOfWork } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';
import { defaultMoneyTerms } from '../../src/testing/terms.js';

export interface KitHarness {
  readonly kits: KitRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the projects and members kits belong to. */
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly users: UserRepository;
  /** For the agreements that set each project's release day. */
  readonly terms: TermsRepository;
  readonly agreements: AgreementRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** The contract every store of kits (#52) passes, each test on an empty one. */
export function kitContract(name: string, create: () => Promise<KitHarness>): void {
  describe(`KitRepository contract (${name})`, () => {
    let harness: KitHarness;
    let owner: string;
    let film: string;
    /** Memberships of the film. */
    let ada: string;
    let grace: string;
    const at = new Date('2026-12-01T18:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    let sequence = 0x100;
    const nextId = () => id((sequence += 1));

    async function person(): Promise<string> {
      const userId = randomUUID();
      await harness.users.provision({
        id: userId,
        clerkUserId: `user_${userId}`,
        email: null,
        emailVerified: false,
        displayName: 'Creator',
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      return userId;
    }

    async function project(
      projectId: string,
      status: ProjectStatus = 'forming',
      timezone = 'Europe/London',
    ): Promise<string> {
      await harness.projects.insert({
        id: projectId,
        title: 'Night Market',
        description: 'A short film.',
        pitchVideoUrl: null,
        plan: null,
        pageStatus: 'draft',
        pageToken: null,
        pageOpenedAt: null,
        pageClosedAt: null,
        timezone,
        status,
        activatedAt: status === 'forming' ? null : at,
        completedAt: status === 'done' ? at : null,
        cancelledAt: status === 'cancelled' ? at : null,
        createdBy: owner,
        createdAt: at,
        updatedAt: at,
        version: 1,
      });
      return projectId;
    }

    async function join(projectId: string, userId: string, role: Role): Promise<string> {
      const membershipId = nextId();
      await harness.memberships.insert({
        id: membershipId,
        projectId,
        userId,
        role,
        roleId: null,
        refCode: `K${membershipId.slice(-7).toUpperCase()}`,
        showOnPage: false,
        joinedAt: at,
        leftAt: null,
      });
      return membershipId;
    }

    /** Agreement `version` of the project, releasing on `releaseDate`. */
    async function agree(projectId: string, version: number, releaseDate: string | null) {
      const proposal: TermsProposal = {
        id: nextId(),
        projectId,
        version,
        parentVersion: version === 1 ? null : version - 1,
        proposedBy: owner,
        status: 'accepted',
        startDate: null,
        endDate: null,
        notes: 'The film.',
        deliverables: [],
        split: [],
        ...defaultMoneyTerms(owner),
        releaseDate,
        acceptances: [],
        createdAt: at,
        closedAt: at,
      };
      const agreement: Agreement = {
        id: nextId(),
        projectId,
        version,
        proposalId: proposal.id,
        proposalVersion: version,
        effectiveFrom: minutes(version),
        startDate: null,
        endDate: null,
        notes: 'The film.',
        deliverables: [],
        split: [{ userId: owner, kind: 'share', bps: 10_000 }],
        ...defaultMoneyTerms(owner),
        releaseDate,
        acceptedBy: [{ userId: owner, acceptedAt: at }],
      };
      await harness.unitOfWork.run(async () => {
        await harness.terms.insert(proposal);
        await harness.agreements.insert(agreement);
      });
    }

    function template(overrides: Partial<KitTemplate> = {}): KitTemplate {
      return {
        projectId: film,
        autoDmKeyword: 'NIGHT',
        dmText: 'DM: {link}',
        pitchCaption: DEFAULT_KIT_TEXTS.pitchCaption,
        releaseCaption: DEFAULT_KIT_TEXTS.releaseCaption,
        updatedBy: owner,
        updatedAt: at,
        version: 2,
        ...overrides,
      };
    }

    function kit(membershipId: string, overrides: Partial<MemberKit> = {}): MemberKit {
      return {
        membershipId,
        projectId: film,
        dmText: null,
        pitchCaption: 'Mine: {link}',
        releaseCaption: null,
        releasePostUrl: null,
        releasePostedAt: null,
        via: 'claude_code',
        updatedAt: at,
        ...overrides,
      };
    }

    beforeEach(async () => {
      harness = await create();
      owner = await person();
      film = await project(id(0xf11));
      ada = await join(film, owner, 'owner');
      grace = await join(film, await person(), 'member');
    });

    it("keeps a project's template once written, and writes it again over the first", async () => {
      expect(await harness.kits.template(film)).toBeNull();

      await harness.kits.saveTemplate(template());
      expect(await harness.kits.template(film)).toEqual(template());

      const again = template({
        autoDmKeyword: null,
        dmText: 'Ask me: {link}',
        updatedAt: minutes(5),
        version: 3,
      });
      await harness.kits.saveTemplate(again);
      expect(await harness.kits.template(film)).toEqual(again);
    });

    it("keeps each member's own kit once changed, and lists a project's", async () => {
      expect(await harness.kits.memberKit(grace)).toBeNull();
      expect(await harness.kits.memberKits(film)).toEqual([]);

      await harness.kits.saveMemberKit(kit(grace));
      const posted = kit(grace, {
        releasePostUrl: 'https://www.youtube.com/watch?v=night',
        releasePostedAt: minutes(5),
        via: 'web',
        updatedAt: minutes(5),
      });
      await harness.kits.saveMemberKit(posted);
      await harness.kits.saveMemberKit(kit(ada, { pitchCaption: null, dmText: 'Hi {link}' }));

      expect(await harness.kits.memberKit(grace)).toEqual(posted);
      expect(
        (await harness.kits.memberKits(film)).sort((a, b) =>
          a.membershipId.localeCompare(b.membershipId),
        ),
      ).toEqual([kit(ada, { pitchCaption: null, dmText: 'Hi {link}' }), posted]);
      const other = await project(id(0xf12));
      expect(await harness.kits.memberKits(other)).toEqual([]);
    });

    it('finds projects not done whose agreement in force releases in a range of days, by id', async () => {
      // Released in range, by its latest agreement only.
      await agree(film, 1, '2026-12-01');
      await agree(film, 2, '2026-12-12');
      // In another time zone, the last day of the range.
      const tokyo = await project(id(0xf13), 'active', 'Asia/Tokyo');
      await agree(tokyo, 1, '2026-12-13');
      // Before the range, after it, done, and with no release date.
      const early = await project(id(0xf14));
      await agree(early, 1, '2026-12-10');
      const late = await project(id(0xf15));
      await agree(late, 1, '2026-12-14');
      const done = await project(id(0xf16), 'done');
      await agree(done, 1, '2026-12-12');
      const undated = await project(id(0xf17));
      await agree(undated, 1, null);
      // A newer agreement that moves the release out of the range.
      const moved = await project(id(0xf18));
      await agree(moved, 1, '2026-12-12');
      await agree(moved, 2, '2026-12-20');
      await project(id(0xf19));

      expect(await harness.kits.releaseCandidates('2026-12-11', '2026-12-13')).toEqual([
        { projectId: film, timezone: 'Europe/London', releaseDate: '2026-12-12' },
        { projectId: tokyo, timezone: 'Asia/Tokyo', releaseDate: '2026-12-13' },
      ]);
      expect(await harness.kits.releaseCandidates('2027-01-01', '2027-01-02')).toEqual([]);
    });

    it('notes each member reminded of a release day once, and each day apart', async () => {
      expect(await harness.kits.remind(film, grace, '2026-12-12', at)).toBe(true);
      expect(await harness.kits.remind(film, grace, '2026-12-12', minutes(15))).toBe(false);
      expect(await harness.kits.remind(film, ada, '2026-12-12', at)).toBe(true);
      expect(await harness.kits.remind(film, grace, '2026-12-19', at)).toBe(true);
    });

    it('lets the template, the kits and the reminders go with their project', async () => {
      const other = await project(id(0xf12));
      const theirs = await join(other, owner, 'owner');
      await harness.kits.saveTemplate(template());
      await harness.kits.saveTemplate(template({ projectId: other }));
      await harness.kits.saveMemberKit(kit(grace));
      await harness.kits.saveMemberKit(kit(theirs, { projectId: other }));
      await harness.kits.remind(film, grace, '2026-12-12', at);

      await harness.projects.delete(film);

      expect(await harness.kits.template(film)).toBeNull();
      expect(await harness.kits.memberKit(grace)).toBeNull();
      expect(await harness.kits.memberKits(film)).toEqual([]);
      expect(await harness.kits.template(other)).toEqual(template({ projectId: other }));
      expect(await harness.kits.memberKits(other)).toEqual([kit(theirs, { projectId: other })]);
    });
  });
}
