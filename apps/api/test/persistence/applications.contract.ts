import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApplicantNote } from '../../src/domain/applicant-notes.js';
import type { Application, ApplicationStatus } from '../../src/domain/applications.js';
import type { Asset } from '../../src/domain/assets.js';
import type { Membership, Role as MemberRole } from '../../src/domain/projects.js';
import type {
  ApplicantQuery,
  ApplicationQuery,
  ApplicationRepository,
} from '../../src/repositories/applications.js';
import type { ApplicantNoteRepository } from '../../src/repositories/applicant-notes.js';
import type { AssetRepository } from '../../src/repositories/assets.js';
import type { MembershipRepository, ProjectRepository } from '../../src/repositories/projects.js';
import type { RoleRepository } from '../../src/repositories/roles.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface ApplicationHarness {
  readonly applications: ApplicationRepository;
  /** The owners' notes on them (#96). */
  readonly applicantNotes: ApplicantNoteRepository;
  /** For the files sent with them. */
  readonly assets: AssetRepository;
  /** For the projects and roles applied to, the people applying, and the members referring them. */
  readonly projects: ProjectRepository;
  readonly memberships: MembershipRepository;
  readonly roles: RoleRepository;
  readonly users: UserRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** Times as numbers, the earliest first, for lists whose order the store doesn't promise. */
function times(dates: readonly Date[]): number[] {
  return dates.map((date) => date.getTime()).sort((a, b) => a - b);
}

/** The contract every store of applications (#93) passes, each test on an empty one. */
export function applicationContract(name: string, create: () => Promise<ApplicationHarness>): void {
  describe(`ApplicationRepository contract (${name})`, () => {
    let harness: ApplicationHarness;
    /** The film, owned by `owner`, with `member` on the team; the album, owned by `rival`. */
    let film: string;
    let album: string;
    let editor: string;
    let grip: string;
    let singer: string;
    let owner: string;
    let rival: string;
    let member: string;
    let ada: string;
    let grace: string;
    let ownership: Membership;
    let referrer: string;
    const at = new Date('2026-12-01T18:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);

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

    async function project(createdBy: string): Promise<string> {
      const projectId = randomUUID();
      await harness.projects.insert({
        id: projectId,
        title: 'Night Market',
        description: 'A short film.',
        pitchVideoUrl: null,
        plan: null,
        pageStatus: 'open',
        pageToken: `${projectId.slice(-12)}${'p'.repeat(10)}`,
        pageOpenedAt: at,
        pageClosedAt: null,
        timezone: 'UTC',
        status: 'forming',
        activatedAt: null,
        completedAt: null,
        cancelledAt: null,
        createdBy,
        createdAt: at,
        updatedAt: at,
        version: 1,
      });
      return projectId;
    }

    async function join(projectId: string, userId: string, role: MemberRole): Promise<Membership> {
      const membershipId = randomUUID();
      const membership: Membership = {
        id: membershipId,
        projectId,
        userId,
        role,
        roleId: null,
        refCode: `V${membershipId.slice(-7).toUpperCase()}`,
        showOnPage: false,
        joinedAt: at,
        leftAt: null,
      };
      await harness.memberships.insert(membership);
      return membership;
    }

    async function role(projectId: string, title: string): Promise<string> {
      const roleId = randomUUID();
      await harness.roles.insert({
        id: roleId,
        projectId,
        title,
        description: null,
        pay: { kind: 'credit' },
        slots: 1,
        adultsOnly: false,
        inPerson: false,
        location: null,
        questions: [],
        videoRequired: false,
        status: 'open',
        position: 'i',
        createdAt: at,
        updatedAt: at,
        version: 1,
      });
      return roleId;
    }

    beforeEach(async () => {
      harness = await create();
      [owner, rival, member, ada, grace] = [
        await person(),
        await person(),
        await person(),
        await person(),
        await person(),
      ];
      film = await project(owner);
      album = await project(rival);
      ownership = await join(film, owner, 'owner');
      await join(album, rival, 'owner');
      referrer = (await join(film, member, 'member')).id;
      editor = await role(film, 'Editor');
      grip = await role(film, 'Grip');
      singer = await role(album, 'Singer');
    });

    function application(overrides: Partial<Application> = {}): Application {
      return {
        id: randomUUID(),
        projectId: film,
        roleId: editor,
        applicantId: ada,
        videoUrl: null,
        answers: [],
        sampleLinks: [],
        adultConfirmedAt: null,
        referredBy: null,
        status: 'open',
        declineMessage: null,
        decidedAt: null,
        decidedBy: null,
        createdAt: at,
        updatedAt: at,
        version: 1,
        ...overrides,
      };
    }

    /** The application closed by `by`, half an hour after it was made. */
    function closed(
      open: Application,
      status: Exclude<ApplicationStatus, 'open'>,
      by: string,
    ): Application {
      const when = new Date(open.createdAt.getTime() + 30 * 60_000);
      return {
        ...open,
        status,
        decidedAt: when,
        decidedBy: by,
        updatedAt: when,
        version: open.version + 1,
      };
    }

    async function inserted(...rows: Application[]): Promise<void> {
      for (const row of rows) await harness.applications.insert(row);
    }

    /** A ready file `ada` uploaded to the film for an application, `n` minutes in. */
    function applicationFile(n: number, overrides: Partial<Asset> = {}): Asset {
      const fileId = id(0x100 + n);
      const projectId = overrides.projectId ?? film;
      return {
        id: fileId,
        projectId,
        scope: 'application',
        applicationId: null,
        kind: 'file',
        status: 'ready',
        title: 'reel.pdf',
        file: {
          name: 'reel.pdf',
          mediaType: 'application/pdf',
          size: 2_048,
          key: `projects/${projectId}/assets/${fileId}`,
        },
        url: null,
        addedBy: ada,
        via: 'web',
        createdAt: minutes(n),
        expiresAt: null,
        addedAt: minutes(n),
        ...overrides,
      };
    }

    /** The same, its upload not yet completed. */
    function unfinishedFile(n: number, overrides: Partial<Asset> = {}): Asset {
      return applicationFile(n, {
        status: 'pending',
        expiresAt: minutes(n + 360),
        addedAt: null,
        ...overrides,
      });
    }

    async function stored(...files: Asset[]): Promise<void> {
      for (const file of files) await harness.assets.insert(file);
    }

    it('keeps an application as it was written', async () => {
      const full = application({
        videoUrl: 'https://youtu.be/abc',
        answers: ['Ten years of cutting.\nShorts, mostly.', 'Next week.'],
        sampleLinks: ['https://vimeo.com/1', 'https://example.com/reel'],
        adultConfirmedAt: at,
        referredBy: referrer,
      });
      const bare = application({ projectId: album, roleId: singer });
      await inserted(full, bare);

      expect(await harness.applications.get(full.id)).toEqual(full);
      expect(await harness.applications.get(bare.id)).toEqual(bare);
      expect(await harness.applications.get(randomUUID())).toBeNull();
    });

    it('holds one open application per person and project', async () => {
      const first = application();
      await harness.applications.insert(first);

      await expect(
        harness.applications.insert(application({ roleId: grip })),
      ).rejects.toMatchObject({ code: 'application_exists' });
      // Another project, or another person, is another matter.
      await inserted(
        application({ projectId: album, roleId: singer }),
        application({ applicantId: grace }),
      );
      // Once the first is closed, they may apply again; closed ones never stand in the way.
      await harness.applications.update(closed(first, 'withdrawn', ada));
      const again = application({ roleId: grip, createdAt: minutes(60) });
      await inserted(again, closed(application(), 'declined', owner));

      expect(await harness.applications.openOf(film, ada)).toEqual(again);
    });

    it('saves an application as it is now', async () => {
      const open = application({ answers: ['Yes.'] });
      await harness.applications.insert(open);
      const declined: Application = {
        ...closed(open, 'declined', owner),
        declineMessage: 'We went another way.\nThank you for applying!',
      };

      await harness.applications.update(declined);

      expect(await harness.applications.get(open.id)).toEqual(declined);
    });

    it('refuses to save an application it does not hold', async () => {
      await expect(harness.applications.update(application())).rejects.toMatchObject({
        code: 'application_not_found',
      });
    });

    it("finds a person's open application to a project", async () => {
      const open = application({ createdAt: minutes(60), updatedAt: minutes(60) });
      await inserted(closed(application(), 'withdrawn', ada), open);

      expect(await harness.applications.openOf(film, ada)).toEqual(open);
      expect(await harness.applications.openOf(album, ada)).toBeNull();
      expect(await harness.applications.openOf(film, grace)).toBeNull();

      await harness.applications.update(closed(open, 'declined', owner));
      expect(await harness.applications.openOf(film, ada)).toBeNull();
    });

    it("lists a project's applications newest first, by role and status, a page at a time", async () => {
      await inserted(
        application({ id: id(1), createdAt: minutes(1) }),
        application({ id: id(2), applicantId: grace, roleId: grip, createdAt: minutes(2) }),
        closed(application({ id: id(3), createdAt: minutes(2) }), 'declined', owner),
        application({ id: id(4), projectId: album, roleId: singer, createdAt: minutes(5) }),
      );
      const ids = async (query: Partial<ApplicationQuery> = {}, projectId = film) =>
        (
          await harness.applications.list(projectId, {
            roleId: null,
            status: null,
            before: null,
            limit: 10,
            ...query,
          })
        ).map((each) => each.id);

      expect(await ids()).toEqual([id(3), id(2), id(1)]);
      expect(await ids({ limit: 1 })).toEqual([id(3), id(2)]);
      expect(await ids({ before: { createdAt: minutes(2), id: id(3) } })).toEqual([id(2), id(1)]);
      expect(await ids({ before: { createdAt: minutes(2), id: id(2) } })).toEqual([id(1)]);
      expect(await ids({ roleId: grip })).toEqual([id(2)]);
      expect(await ids({ status: 'declined' })).toEqual([id(3)]);
      expect(await ids({ status: 'open' })).toEqual([id(2), id(1)]);
      expect(await ids({ roleId: editor, status: 'open' })).toEqual([id(1)]);
      expect(await ids({}, album)).toEqual([id(4)]);
      expect(await ids({}, randomUUID())).toEqual([]);
    });

    it("lists a person's own applications, to every project, newest first, a page at a time", async () => {
      await inserted(
        closed(application({ id: id(1), createdAt: minutes(1) }), 'withdrawn', ada),
        application({ id: id(2), projectId: album, roleId: singer, createdAt: minutes(3) }),
        application({ id: id(3), createdAt: minutes(2) }),
        application({ id: id(4), applicantId: grace, createdAt: minutes(4) }),
      );
      const ids = async (applicantId: string, query: Partial<ApplicantQuery> = {}) =>
        (await harness.applications.listOf(applicantId, { before: null, limit: 10, ...query })).map(
          (each) => each.id,
        );

      expect(await ids(ada)).toEqual([id(2), id(3), id(1)]);
      expect(await ids(ada, { limit: 1 })).toEqual([id(2), id(3)]);
      expect(await ids(ada, { before: { createdAt: minutes(3), id: id(2) } })).toEqual([
        id(3),
        id(1),
      ]);
      expect(await ids(grace)).toEqual([id(4)]);
      expect(await ids(randomUUID())).toEqual([]);
    });

    it('tells when a person applied after a time, to any project, closed ones included', async () => {
      await inserted(
        closed(application({ createdAt: minutes(-120) }), 'withdrawn', ada),
        application({ projectId: album, roleId: singer, createdAt: minutes(-30) }),
        application({ createdAt: minutes(0) }),
        application({ applicantId: grace, createdAt: minutes(-10) }),
      );

      expect(times(await harness.applications.appliedSince(ada, minutes(-60)))).toEqual(
        times([minutes(-30), minutes(0)]),
      );
      // Strictly after: an application made at `since` is out of the window.
      expect(times(await harness.applications.appliedSince(ada, minutes(-30)))).toEqual(
        times([minutes(0)]),
      );
      expect(times(await harness.applications.appliedSince(ada, minutes(-180)))).toEqual(
        times([minutes(-120), minutes(-30), minutes(0)]),
      );
      expect(times(await harness.applications.appliedSince(grace, minutes(-60)))).toEqual(
        times([minutes(-10)]),
      );
      expect(await harness.applications.appliedSince(ada, minutes(1))).toEqual([]);
    });

    it("counts the applications a member's link brought, whatever became of them (#52)", async () => {
      await inserted(
        application({ referredBy: referrer }),
        closed(
          application({ applicantId: grace, roleId: grip, referredBy: referrer }),
          'declined',
          owner,
        ),
        application({ applicantId: owner, projectId: album, roleId: singer }),
      );

      expect(await harness.applications.countReferred(referrer)).toBe(2);
      expect(await harness.applications.countReferred(ownership.id)).toBe(0);
    });

    it('knows when an owner is reviewing an applicant: an open application to their project', async () => {
      await inserted(application(), closed(application({ applicantId: grace }), 'declined', owner));

      expect(await harness.applications.reviewing(owner, ada)).toBe(true);
      // Not a closed application, a member who isn't an owner, or another project's owner:
      expect(await harness.applications.reviewing(owner, grace)).toBe(false);
      expect(await harness.applications.reviewing(member, ada)).toBe(false);
      expect(await harness.applications.reviewing(rival, ada)).toBe(false);
      expect(await harness.applications.reviewing(ada, owner)).toBe(false);

      // Nor an owner who has left.
      await harness.memberships.update({ ...ownership, leftAt: minutes(5) });
      expect(await harness.applications.reviewing(owner, ada)).toBe(false);
    });

    it('finds the files a person uploaded that wait to go in an application, the oldest first', async () => {
      const open = application();
      await inserted(open);
      const ready = applicationFile(3);
      const unfinished = unfinishedFile(1);
      const sent = applicationFile(2, { applicationId: open.id });
      const graces = applicationFile(4, { addedBy: grace });
      const elsewhere = applicationFile(5, { projectId: album });
      await stored(ready, unfinished, sent, graces, elsewhere);

      expect(await harness.assets.waitingApplicationFiles(film, ada)).toEqual([unfinished, ready]);
      expect(await harness.assets.waitingApplicationFiles(film, grace)).toEqual([graces]);
      expect(await harness.assets.waitingApplicationFiles(album, ada)).toEqual([elsewhere]);
      expect(await harness.assets.waitingApplicationFiles(film, owner)).toEqual([]);
      expect(await harness.assets.applicationFiles(open.id)).toEqual([sent]);
    });

    it('puts into an application the ready files its applicant uploaded, each once', async () => {
      const earlier = closed(application({ createdAt: minutes(-60) }), 'withdrawn', ada);
      const open = application();
      await inserted(earlier, open);
      const reel = applicationFile(1);
      const deck = applicationFile(2);
      const unfinished = unfinishedFile(3);
      const graces = applicationFile(4, { addedBy: grace });
      const taken = applicationFile(5, { applicationId: earlier.id });
      const elsewhere = applicationFile(6, { projectId: album });
      const projects = applicationFile(7, { scope: 'project' });
      await stored(reel, deck, unfinished, graces, taken, elsewhere, projects);

      expect(
        await harness.assets.attachToApplication(open, [
          deck.id,
          reel.id,
          reel.id,
          unfinished.id,
          graces.id,
          taken.id,
          elsewhere.id,
          projects.id,
          randomUUID(),
        ]),
      ).toBe(2);
      expect(await harness.assets.attachToApplication(open, [reel.id])).toBe(0);
      expect(await harness.assets.attachToApplication(open, [])).toBe(0);

      expect(await harness.assets.applicationFiles(open.id)).toEqual([
        { ...reel, applicationId: open.id },
        { ...deck, applicationId: open.id },
      ]);
      expect(await harness.assets.applicationFiles(earlier.id)).toEqual([taken]);
      expect(await harness.assets.waitingApplicationFiles(film, ada)).toEqual([unfinished]);
      expect(await harness.assets.getApplicationFile(film, graces.id)).toEqual(graces);
      expect(await harness.assets.getApplicationFile(album, elsewhere.id)).toEqual(elsewhere);
      expect(await harness.assets.get(film, projects.id)).toEqual(projects);
    });

    it('counts the files that went in with each application, leaving out those with none', async () => {
      const [open, other, bare] = [
        application(),
        application({ applicantId: grace }),
        application({ applicantId: member, roleId: grip }),
      ];
      await inserted(open, other, bare);
      await stored(
        applicationFile(1, { applicationId: open.id }),
        applicationFile(2, { applicationId: open.id }),
        applicationFile(3, { applicationId: other.id, addedBy: grace }),
        applicationFile(4),
      );

      const counts = await harness.assets.applicationFileCounts([open.id, bare.id, other.id]);

      expect(new Map(counts)).toEqual(
        new Map([
          [open.id, 2],
          [other.id, 1],
        ]),
      );
      expect((await harness.assets.applicationFileCounts([open.id])).get(other.id)).toBeUndefined();
      expect(await harness.assets.applicationFileCounts([])).toEqual(new Map());
    });

    it('saves an application file once its upload completes', async () => {
      const upload = unfinishedFile(1);
      await stored(upload);
      const ready: Asset = { ...upload, status: 'ready', expiresAt: null, addedAt: minutes(2) };

      await harness.assets.update(ready);

      expect(await harness.assets.getApplicationFile(film, upload.id)).toEqual(ready);
    });

    it('removes application files that went in no application, once old, the oldest first', async () => {
      const open = application();
      await inserted(open);
      const early = applicationFile(1);
      const late = applicationFile(2, { addedBy: grace });
      const unfinished = unfinishedFile(3);
      const fresh = applicationFile(10);
      const sent = applicationFile(0, { applicationId: open.id });
      const projects = applicationFile(4, { scope: 'project' });
      await stored(fresh, unfinished, late, early, sent, projects);

      expect(await harness.assets.deleteUnusedApplicationFiles(minutes(5), 2)).toEqual([
        early,
        late,
      ]);
      expect(await harness.assets.deleteUnusedApplicationFiles(minutes(5), 10)).toEqual([
        unfinished,
      ]);
      expect(await harness.assets.deleteUnusedApplicationFiles(minutes(5), 10)).toEqual([]);

      expect(await harness.assets.getApplicationFile(film, fresh.id)).toEqual(fresh);
      expect(await harness.assets.applicationFiles(open.id)).toEqual([sent]);
      expect(await harness.assets.get(film, projects.id)).toEqual(projects);
      expect(await harness.assets.discardedKeys(10)).toEqual(
        [early, late, unfinished].map((file) => file.file!.key),
      );
    });

    it('lets its applications go with their project, their files and notes with them', async () => {
      const gone = application();
      const kept = application({ projectId: album, roleId: singer });
      await inserted(gone, kept);
      const file = applicationFile(1, { applicationId: gone.id });
      await stored(file);
      await harness.applicantNotes.insert(note(gone, 1));
      const keptNote = note(kept, 2, { projectId: album, authorId: rival });
      await harness.applicantNotes.insert(keptNote);

      await harness.projects.delete(film);

      expect(await harness.applications.get(gone.id)).toBeNull();
      expect(await harness.applications.get(kept.id)).toEqual(kept);
      expect(await harness.assets.applicationFiles(gone.id)).toEqual([]);
      expect(await harness.assets.discardedKeys(10)).toEqual([file.file!.key]);
      const all = { before: null, limit: 10 };
      expect(await harness.applicantNotes.list(gone.id, all)).toEqual([]);
      expect(await harness.applicantNotes.list(kept.id, all)).toEqual([keptNote]);
    });

    it('deletes applications decided before a time, their files and notes with them, never open ones (#58)', async () => {
      const declined = closed(application(), 'declined', owner);
      const cutoff = new Date(declined.decidedAt!.getTime() + 1);
      const withdrawnAtCutoff = {
        ...closed(application({ applicantId: grace, roleId: grip }), 'withdrawn', grace),
        decidedAt: cutoff,
        updatedAt: cutoff,
      };
      const open = application({ projectId: album, roleId: singer, applicantId: grace });
      await inserted(declined, withdrawnAtCutoff, open);
      const goneFile = applicationFile(1, { applicationId: declined.id });
      const keptFile = applicationFile(2, {
        projectId: album,
        applicationId: open.id,
        addedBy: grace,
      });
      await stored(goneFile, keptFile);
      await harness.applicantNotes.insert(note(declined, 1));
      const keptNote = note(open, 2, { projectId: album, authorId: rival });
      await harness.applicantNotes.insert(keptNote);

      expect(await harness.applications.purgeDecidedBefore(cutoff)).toBe(1);

      expect(await harness.applications.get(declined.id)).toBeNull();
      expect(await harness.applications.get(withdrawnAtCutoff.id)).toEqual(withdrawnAtCutoff);
      expect(await harness.applications.get(open.id)).toEqual(open);
      expect(await harness.assets.applicationFiles(declined.id)).toEqual([]);
      expect(await harness.assets.applicationFiles(open.id)).toEqual([keptFile]);
      expect(await harness.assets.discardedKeys(10)).toEqual([goneFile.file!.key]);
      const all = { before: null, limit: 10 };
      expect(await harness.applicantNotes.list(declined.id, all)).toEqual([]);
      expect(await harness.applicantNotes.list(open.id, all)).toEqual([keptNote]);
      expect(await harness.applications.purgeDecidedBefore(cutoff)).toBe(0);
    });

    /** A note by the film's owner on an application, `n` minutes in, with the id `n`. */
    function note(
      on: Application,
      n: number,
      overrides: Partial<ApplicantNote> = {},
    ): ApplicantNote {
      return {
        id: id(n),
        projectId: on.projectId,
        applicationId: on.id,
        authorId: owner,
        body: `Note ${String(n)}: strong reel.`,
        via: 'web',
        createdAt: minutes(n),
        ...overrides,
      };
    }

    describe('notes on applicants (#96)', () => {
      it("lists an application's notes newest first, in pages, and only that application's", async () => {
        const open = application();
        const other = application({ applicantId: grace });
        await inserted(open, other);
        const first = note(open, 1);
        const byClaude = note(open, 2, { via: 'claude_code' });
        // Two at the same time: the higher id first, as Postgres orders them.
        const tieLow = note(open, 3, { createdAt: minutes(5) });
        const tieHigh = note(open, 4, { createdAt: minutes(5) });
        const elsewhere = note(other, 5);
        for (const row of [tieLow, first, elsewhere, byClaude, tieHigh]) {
          await harness.applicantNotes.insert(row);
        }

        const page = await harness.applicantNotes.list(open.id, { before: null, limit: 10 });

        expect(page).toEqual([tieHigh, tieLow, byClaude, first]);
        expect(await harness.applicantNotes.list(open.id, { before: null, limit: 1 })).toEqual([
          tieHigh,
          tieLow,
        ]);
        expect(
          await harness.applicantNotes.list(open.id, {
            before: { createdAt: tieLow.createdAt, id: tieLow.id },
            limit: 10,
          }),
        ).toEqual([byClaude, first]);
        expect(await harness.applicantNotes.list(other.id, { before: null, limit: 10 })).toEqual([
          elsewhere,
        ]);
      });
    });
  });
}
