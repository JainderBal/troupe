import { beforeEach, describe, expect, it } from 'vitest';
import {
  APPLICATION_FILES_BYTES,
  type ApplicationInput,
  APPLICATIONS_PER_DAY,
  MAX_APPLICATION_FILES,
  UNUSED_APPLICATION_FILE_TTL_MS,
} from '../domain/applications.js';
import type { Asset } from '../domain/assets.js';
import { MAX_MEMBERS } from '../domain/invitations.js';
import { encodeCursor } from '../domain/pagination.js';
import type { Project } from '../domain/projects.js';
import type { Role } from '../domain/roles.js';
import type { Actor, User } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';

/** A PDF's first bytes, then spaces up to `size`. */
function pdf(size = 64): Uint8Array {
  const bytes = new Uint8Array(size).fill(0x20);
  bytes.set(new TextEncoder().encode('%PDF-1.7\n%'));
  return bytes;
}

describe('ApplicationService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the film. */
  let ada: Actor;
  /** On the film's team. */
  let grace: Actor;
  /** Not in it: they apply. */
  let linus: Actor;
  let alan: Actor;
  let film: Project;
  let token: string;
  /** Paid, so for adults only; it asks one question, and for a video. */
  let editor: Role;
  /** Credit only: no question, no video. */
  let runner: Role;
  let graceRef: string;

  beforeEach(async () => {
    clock = new FixedClock('2026-12-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, linus, alan] = [
      await signIn('ada'),
      await signIn('grace'),
      await signIn('linus'),
      await signIn('alan'),
    ];
    ({ project: film } = await memory.projects.create(ada, {
      title: 'Night Market',
      description: 'A short film shot across two channels.',
    }));
    graceRef = (await addMember(memory, film.id, grace.userId)).refCode;
    editor = await memory.roles.create(ada, film.id, {
      title: 'Editor',
      pay: { kind: 'share', bps: 1_000 },
      questions: ['What have you cut before?'],
    });
    runner = await memory.roles.create(ada, film.id, {
      title: 'Runner',
      pay: { kind: 'credit' },
      videoRequired: false,
    });
    token = await open(film);
  });

  /** Signs the development user `name` in, creating them on first use. */
  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  /** Opens the project's page as its owner, and gives its token. */
  async function open(project: Project): Promise<string> {
    const { url } = await memory.pages.open(ada, project.id);
    return (url ?? '').slice(`${TEST_WEB_ORIGIN}/p/`.length);
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  /** What someone sends for the editor's role, unless told otherwise. */
  function forEditor(overrides: Partial<ApplicationInput> = {}): ApplicationInput {
    return {
      roleId: editor.id,
      videoUrl: 'https://youtu.be/why-me',
      answers: ['Two shorts and a music video.'],
      sampleLinks: ['https://vimeo.com/123'],
      adultConfirmed: true,
      ...overrides,
    };
  }

  /** Uploads a PDF for an application as `actor`, a minute on, completed unless told not to. */
  async function uploadFor(
    actor: Actor,
    { size = 64, complete = true }: { size?: number; complete?: boolean } = {},
  ): Promise<Asset> {
    clock.advance({ minutes: 1 });
    const ticket = await memory.applications.requestUpload(actor, token, {
      filename: 'reel.pdf',
      size,
    });
    await memory.storage.upload(ticket.upload, pdf(size));
    if (!complete) return ticket.asset;
    return memory.applications.completeUpload(actor, token, ticket.asset.id);
  }

  function events(prefix: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith(prefix))
      .map(({ type, actorId, audience, payload }) => ({ type, actorId, audience, payload }));
  }

  describe('apply', () => {
    it('takes an application for an open role, with its files, crediting the member who referred', async () => {
      const reel = await uploadFor(linus);
      clock.advance({ minutes: 5 });

      const sent = await memory.applications.apply(
        linus,
        token,
        forEditor({ assetIds: [reel.id], ref: graceRef.toLowerCase() }),
      );

      const grace_ = await memory.membershipRepository.get(film.id, grace.userId);
      expect(sent).toEqual({
        application: {
          id: sent.application.id,
          projectId: film.id,
          roleId: editor.id,
          applicantId: linus.userId,
          videoUrl: 'https://youtu.be/why-me',
          answers: ['Two shorts and a music video.'],
          sampleLinks: ['https://vimeo.com/123'],
          adultConfirmedAt: clock.now(),
          referredBy: grace_!.id,
          status: 'open',
          declineMessage: null,
          decidedAt: null,
          decidedBy: null,
          createdAt: clock.now(),
          updatedAt: clock.now(),
          version: 1,
        },
        projectTitle: 'Night Market',
        roleTitle: 'Editor',
        files: [{ ...reel, applicationId: sent.application.id }],
      });
      expect(events('application.')).toEqual([
        {
          type: 'application.submitted',
          actorId: linus.userId,
          audience: { kind: 'owners' },
          payload: {
            applicationId: sent.application.id,
            applicantId: linus.userId,
            roleId: editor.id,
            roleTitle: 'Editor',
          },
        },
      ]);
      // The file stays out of the project's own files.
      expect((await memory.assets.list(ada, film.id)).items).toEqual([]);
    });

    it('drops a referral code that is no current member’s, and takes the application', async () => {
      const other = (
        await memory.projects.create(alan, { title: 'Album', description: 'An album.' })
      ).project;
      const elsewhere = await addMember(memory, other.id, grace.userId);

      for (const ref of [elsewhere.refCode, 'NOT-A-CODE', 'ZZZZZZZZ']) {
        const { application } = await memory.applications.apply(linus, token, {
          roleId: runner.id,
          ref,
        });
        expect(application.referredBy).toBeNull();
        await memory.applications.withdraw(linus, application.id);
      }
    });

    it('refuses a page that is not open, or a role that is not, as not found', async () => {
      const closedRole = await memory.roles.create(ada, film.id, {
        title: 'Colourist',
        pay: { kind: 'credit' },
      });
      await memory.roles.close(ada, film.id, closedRole.id);
      const elsewhere = await memory.roles.create(
        alan,
        (await memory.projects.create(alan, { title: 'Album', description: 'An album.' })).project
          .id,
        {
          title: 'Singer',
          pay: { kind: 'credit' },
        },
      );

      for (const roleId of [closedRole.id, elsewhere.id, 'not-a-uuid']) {
        await expect(memory.applications.apply(linus, token, { roleId })).rejects.toMatchObject({
          code: 'role_not_found',
        });
      }
      await expect(
        memory.applications.apply(linus, 'x'.repeat(22), { roleId: runner.id }),
      ).rejects.toMatchObject({ code: 'page_not_found' });

      const rotated = (await memory.pages.rotate(ada, film.id)).url;
      await expect(
        memory.applications.apply(linus, token, { roleId: runner.id }),
      ).rejects.toMatchObject({ code: 'page_not_found' });
      token = (rotated ?? '').slice(`${TEST_WEB_ORIGIN}/p/`.length);
      await memory.pages.close(ada, film.id);
      await expect(
        memory.applications.apply(linus, token, { roleId: runner.id }),
      ).rejects.toMatchObject({ code: 'page_not_found' });
      expect(events('application.')).toEqual([]);
    });

    it('holds one open application per person and project', async () => {
      const first = await memory.applications.apply(linus, token, { roleId: runner.id });

      await expect(memory.applications.apply(linus, token, forEditor())).rejects.toMatchObject({
        code: 'application_exists',
      });

      await memory.applications.withdraw(linus, first.application.id);
      const again = await memory.applications.apply(linus, token, forEditor());
      expect(again.application.status).toBe('open');
    });

    it('refuses the project’s own members, and anyone once the project is done', async () => {
      await expect(
        memory.applications.apply(grace, token, { roleId: runner.id }),
      ).rejects.toMatchObject({ code: 'already_member' });
      await expect(
        memory.applications.apply(ada, token, { roleId: runner.id }),
      ).rejects.toMatchObject({ code: 'already_member' });

      const current = await memory.projectRepository.get(film.id);
      await memory.projectRepository.update({ ...current!, status: 'done' });
      await expect(
        memory.applications.apply(linus, token, { roleId: runner.id }),
      ).rejects.toMatchObject({ code: 'project_done' });
    });

    it('refuses what breaks the role’s rules, every rule at once', async () => {
      const error = await memory.applications
        .apply(linus, token, { roleId: editor.id, answers: [] })
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: 'application_invalid',
        fieldErrors: [
          { path: 'videoUrl', code: 'video_required' },
          { path: 'answers', code: 'answers_mismatch' },
          { path: 'adultConfirmed', code: 'adult_confirmation_required' },
        ],
      });
    });

    it('takes only finished files the applicant uploaded for this project, in no application yet', async () => {
      const unfinished = await uploadFor(linus, { complete: false });
      const alans = await uploadFor(alan);
      const other = (
        await memory.projects.create(alan, { title: 'Album', description: 'An album.' })
      ).project;
      await memory.roles.create(alan, other.id, { title: 'Singer', pay: { kind: 'credit' } });
      const { url } = await memory.pages.open(alan, other.id);
      const elsewhereToken = (url ?? '').slice(`${TEST_WEB_ORIGIN}/p/`.length);
      clock.advance({ minutes: 1 });
      const ticket = await memory.applications.requestUpload(linus, elsewhereToken, {
        filename: 'reel.pdf',
        size: 64,
      });
      await memory.storage.upload(ticket.upload, pdf());
      const elsewhere = await memory.applications.completeUpload(
        linus,
        elsewhereToken,
        ticket.asset.id,
      );

      const error = await memory.applications
        .apply(linus, token, {
          roleId: runner.id,
          assetIds: [unfinished.id, alans.id, elsewhere.id],
        })
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: 'application_invalid',
        fieldErrors: [
          { path: 'assetIds.0', code: 'file_incomplete' },
          { path: 'assetIds.1', code: 'file_not_found' },
          { path: 'assetIds.2', code: 'file_not_found' },
        ],
      });
    });

    it(`takes ${APPLICATIONS_PER_DAY} applications a day from one person, across projects`, async () => {
      for (let n = 0; n < APPLICATIONS_PER_DAY; n += 1) {
        const { application } = await memory.applications.apply(linus, token, {
          roleId: runner.id,
        });
        await memory.applications.withdraw(linus, application.id);
        clock.advance({ minutes: 10 });
      }

      // The first of them leaves the day's window when the wait says.
      const wait = 24 * 60 * 60 - APPLICATIONS_PER_DAY * 10 * 60;
      await expect(
        memory.applications.apply(linus, token, { roleId: runner.id }),
      ).rejects.toMatchObject({ code: 'too_many_applications', retryAfterSeconds: wait });
      clock.advance({ ms: wait * 1_000 });
      await expect(
        memory.applications.apply(linus, token, { roleId: runner.id }),
      ).resolves.toMatchObject({ application: { status: 'open' } });
    });

    it('is for people in the web app, never their Claude', async () => {
      await expect(
        memory.applications.apply(agent(linus), token, { roleId: runner.id }),
      ).rejects.toMatchObject({ code: 'agent_not_allowed' });
      await expect(
        memory.applications.requestUpload(agent(linus), token, {
          filename: 'reel.pdf',
          size: 64,
        }),
      ).rejects.toMatchObject({ code: 'agent_not_allowed' });
    });
  });

  describe('uploads', () => {
    it('refuses video files, which go in as links', async () => {
      await expect(
        memory.applications.requestUpload(linus, token, { filename: 'reel.mp4', size: 64 }),
      ).rejects.toMatchObject({
        code: 'asset_invalid',
        fieldErrors: [{ code: 'video_not_allowed' }],
      });
    });

    it(`holds up to ${MAX_APPLICATION_FILES} waiting files and ${APPLICATION_FILES_BYTES / 1024 ** 2} MB`, async () => {
      for (let n = 0; n < MAX_APPLICATION_FILES; n += 1) await uploadFor(linus);
      await expect(uploadFor(linus)).rejects.toMatchObject({ code: 'application_files_full' });
      // Another person's room is their own.
      await expect(uploadFor(alan, { size: APPLICATION_FILES_BYTES - 64 })).resolves.toMatchObject({
        scope: 'application',
      });
      await expect(uploadFor(alan, { size: 128 })).rejects.toMatchObject({
        code: 'application_files_full',
      });
    });

    it('completes only the uploader’s own file, checked as a project’s files are', async () => {
      const ticket = await memory.applications.requestUpload(linus, token, {
        filename: 'reel.pdf',
        size: 64,
      });

      await expect(
        memory.applications.completeUpload(linus, token, ticket.asset.id),
      ).rejects.toMatchObject({ code: 'upload_missing' });
      await memory.storage.upload(ticket.upload, pdf());
      await expect(
        memory.applications.completeUpload(alan, token, ticket.asset.id),
      ).rejects.toMatchObject({ code: 'asset_not_found' });
      const ready = await memory.applications.completeUpload(linus, token, ticket.asset.id);

      expect(ready).toMatchObject({ status: 'ready', scope: 'application', expiresAt: null });
      expect(await memory.applications.completeUpload(linus, token, ticket.asset.id)).toEqual(
        ready,
      );
    });

    it('lets files that go in no application go after a day', async () => {
      const used = await uploadFor(linus);
      const unused = await uploadFor(linus);
      await memory.applications.apply(linus, token, { roleId: runner.id, assetIds: [used.id] });

      clock.advance({ ms: UNUSED_APPLICATION_FILE_TTL_MS });
      const result = await memory.assets.cleanUp();

      expect(result).toEqual({ expired: 0, unused: 1, deleted: 1 });
      expect(await memory.assetRepository.getApplicationFile(film.id, unused.id)).toBeNull();
      expect(await memory.assetRepository.getApplicationFile(film.id, used.id)).not.toBeNull();
    });
  });

  describe('the applicant', () => {
    it('reads their own applications, newest first, and never anyone else’s', async () => {
      const first = await memory.applications.apply(linus, token, { roleId: runner.id });
      await memory.applications.withdraw(linus, first.application.id);
      clock.advance({ minutes: 1 });
      const second = await memory.applications.apply(linus, token, forEditor());
      clock.advance({ minutes: 1 });
      const alans = await memory.applications.apply(alan, token, { roleId: runner.id });

      const page = await memory.applications.listOwn(linus, { limit: 1 });
      expect(page.items).toEqual([
        { application: second.application, projectTitle: 'Night Market', roleTitle: 'Editor' },
      ]);
      expect(page.nextCursor).toBe(
        encodeCursor([second.application.createdAt.toISOString(), second.application.id]),
      );
      const next = await memory.applications.listOwn(linus, { cursor: page.nextCursor });
      expect(next.items.map(({ application }) => application.status)).toEqual(['withdrawn']);

      expect(await memory.applications.getOwn(linus, second.application.id)).toEqual(second);
      await expect(memory.applications.getOwn(linus, alans.application.id)).rejects.toMatchObject({
        code: 'application_not_found',
      });
      await expect(memory.applications.listOwn(agent(linus))).rejects.toMatchObject({
        code: 'agent_not_allowed',
      });
    });

    it('withdraws an open application, once; the owners hear of it', async () => {
      const { application } = await memory.applications.apply(linus, token, {
        roleId: runner.id,
      });
      clock.advance({ minutes: 3 });

      const withdrawn = await memory.applications.withdraw(linus, application.id);
      const again = await memory.applications.withdraw(linus, application.id);

      expect(withdrawn.application).toEqual({
        ...application,
        status: 'withdrawn',
        decidedAt: clock.now(),
        decidedBy: linus.userId,
        updatedAt: clock.now(),
        version: 2,
      });
      expect(again).toEqual(withdrawn);
      expect(events('application.withdrawn')).toEqual([
        {
          type: 'application.withdrawn',
          actorId: linus.userId,
          audience: { kind: 'owners' },
          payload: {
            applicationId: application.id,
            applicantId: linus.userId,
            roleId: runner.id,
            roleTitle: 'Runner',
          },
        },
      ]);
      await expect(memory.applications.withdraw(alan, application.id)).rejects.toMatchObject({
        code: 'application_not_found',
      });
    });

    it('downloads the files they sent, and only those', async () => {
      const reel = await uploadFor(linus);
      const { application } = await memory.applications.apply(linus, token, {
        roleId: runner.id,
        assetIds: [reel.id],
      });

      const download = await memory.applications.downloadOwn(linus, application.id, reel.id);
      expect(download.url).toMatch(/^http:\/\/localhost:4000\//);
      await expect(
        memory.applications.downloadOwn(alan, application.id, reel.id),
      ).rejects.toMatchObject({ code: 'application_not_found' });
      await expect(
        memory.applications.downloadOwn(linus, application.id, film.id),
      ).rejects.toMatchObject({ code: 'asset_not_found' });
    });
  });

  describe('the owners', () => {
    it('list the project’s applications by role and status, with who applied and who referred them', async () => {
      const reel = await uploadFor(linus);
      const deck = await uploadFor(linus);
      const linuses = await memory.applications.apply(
        linus,
        token,
        forEditor({ ref: graceRef, assetIds: [reel.id, deck.id] }),
      );
      clock.advance({ minutes: 1 });
      const alans = await memory.applications.apply(alan, token, { roleId: runner.id });
      await memory.applications.decline(ada, film.id, alans.application.id);

      const page = await memory.applications.list(ada, film.id);
      const graceMembership = await memory.membershipRepository.get(film.id, grace.userId);

      expect(page.items).toEqual([
        {
          application: (await memory.applicationRepository.get(alans.application.id))!,
          roleTitle: 'Runner',
          applicant: { id: alan.userId, displayName: 'alan', handle: null, avatarUrl: null },
          referrer: null,
          fileCount: 0,
        },
        {
          application: linuses.application,
          roleTitle: 'Editor',
          applicant: expect.objectContaining({ id: linus.userId, displayName: 'linus' }) as unknown,
          referrer: {
            membershipId: graceMembership!.id,
            userId: grace.userId,
            displayName: 'grace',
          },
          fileCount: 2,
        },
      ]);
      expect(
        (await memory.applications.list(ada, film.id, { status: 'open' })).items.map(
          ({ application }) => application.id,
        ),
      ).toEqual([linuses.application.id]);
      expect(
        (await memory.applications.list(ada, film.id, { roleId: runner.id })).items.map(
          ({ application }) => application.id,
        ),
      ).toEqual([alans.application.id]);
    });

    it('show the applicant’s handle and picture only while the application is open', async () => {
      // Pictures come from Clerk, so the store is told directly.
      const users = identity.store.table<User>('users');
      users.set(linus.userId, {
        ...users.get(linus.userId)!,
        handle: 'linus',
        avatarUrl: 'https://img.example.com/linus.png',
      });
      const { application } = await memory.applications.apply(linus, token, {
        roleId: runner.id,
      });

      expect((await memory.applications.get(ada, film.id, application.id)).applicant).toEqual({
        id: linus.userId,
        displayName: 'linus',
        handle: 'linus',
        avatarUrl: 'https://img.example.com/linus.png',
      });
      await memory.applications.decline(ada, film.id, application.id);
      expect((await memory.applications.get(ada, film.id, application.id)).applicant).toEqual({
        id: linus.userId,
        displayName: 'linus',
        handle: null,
        avatarUrl: null,
      });
    });

    it('decline an open application with a message, once; nobody else may', async () => {
      const { application } = await memory.applications.apply(linus, token, forEditor());
      clock.advance({ hours: 2 });

      await expect(
        memory.applications.decline(grace, film.id, application.id),
      ).rejects.toMatchObject({ code: 'not_allowed' });
      await expect(
        memory.applications.decline(agent(ada), film.id, application.id),
      ).rejects.toMatchObject({ code: 'agent_not_allowed' });
      await expect(
        memory.applications.decline(ada, film.id, application.id, { message: 'a'.repeat(1_001) }),
      ).rejects.toMatchObject({ code: 'decline_invalid' });

      const declined = await memory.applications.decline(ada, film.id, application.id, {
        message: '  We went another way. Thank you!  ',
      });
      const again = await memory.applications.decline(ada, film.id, application.id, {
        message: 'Something else',
      });

      expect(declined.application).toEqual({
        ...application,
        status: 'declined',
        declineMessage: 'We went another way. Thank you!',
        decidedAt: clock.now(),
        decidedBy: ada.userId,
        updatedAt: clock.now(),
        version: 2,
      });
      expect(again).toEqual(declined);
      expect(events('application.declined')).toEqual([
        {
          type: 'application.declined',
          actorId: ada.userId,
          audience: { kind: 'owners' },
          payload: {
            applicationId: application.id,
            applicantId: linus.userId,
            roleId: editor.id,
            roleTitle: 'Editor',
          },
        },
      ]);
      await expect(memory.applications.withdraw(linus, application.id)).rejects.toMatchObject({
        code: 'application_closed',
      });
    });

    it('are the only ones in the project who read applications, with their own Claude Code', async () => {
      const reel = await uploadFor(linus);
      const { application } = await memory.applications.apply(linus, token, {
        roleId: runner.id,
        assetIds: [reel.id],
      });

      for (const [actor, code] of [
        [grace, 'not_allowed'],
        [agent(grace), 'not_allowed'],
        [linus, 'project_not_found'],
      ] as const) {
        await expect(memory.applications.list(actor, film.id)).rejects.toMatchObject({ code });
        await expect(memory.applications.get(actor, film.id, application.id)).rejects.toMatchObject(
          { code },
        );
        await expect(
          memory.applications.download(actor, film.id, application.id, reel.id),
        ).rejects.toMatchObject({ code });
      }
      // An owner's Claude Code reads them too (#96), and never decides on one.
      for (const actor of [ada, agent(ada)]) {
        expect((await memory.applications.list(actor, film.id)).items).toHaveLength(1);
        const details = await memory.applications.get(actor, film.id, application.id);
        expect(details.files).toEqual([{ ...reel, applicationId: application.id }]);
        await expect(
          memory.applications.download(actor, film.id, application.id, reel.id),
        ).resolves.toMatchObject({ url: expect.any(String) as unknown });
      }
    });

    it('find applications in their own project only', async () => {
      const { application } = await memory.applications.apply(linus, token, {
        roleId: runner.id,
      });
      const other = (await memory.projects.create(ada, { title: 'Album' })).project;

      await expect(memory.applications.get(ada, other.id, application.id)).rejects.toMatchObject({
        code: 'application_not_found',
      });
      await expect(
        memory.applications.decline(ada, other.id, application.id),
      ).rejects.toMatchObject({ code: 'application_not_found' });
    });
  });

  describe('accepting (#94)', () => {
    /** The applicant's membership of the film, if any. */
    const membershipOf = (actor: Actor) => memory.membershipRepository.get(film.id, actor.userId);

    it('makes the applicant a joining member for their role, once, and closes a full role', async () => {
      // Terms the team had open no longer name everyone once someone joins.
      await memory.terms.propose(ada, film.id, {
        deliverables: [],
        split: [
          { userId: ada.userId, bps: 5_000 },
          { userId: grace.userId, bps: 5_000 },
        ],
      });
      const { application } = await memory.applications.apply(linus, token, {
        roleId: runner.id,
      });
      clock.advance({ hours: 2 });

      const review = await memory.applications.accept(ada, film.id, application.id);
      const again = await memory.applications.accept(ada, film.id, application.id);

      expect(review.application).toEqual({
        ...application,
        status: 'accepted',
        decidedAt: clock.now(),
        decidedBy: ada.userId,
        updatedAt: clock.now(),
        version: 2,
      });
      expect(again).toEqual(review);
      const membership = await membershipOf(linus);
      expect(membership).toMatchObject({
        role: 'joining',
        roleId: runner.id,
        showOnPage: false,
        joinedAt: clock.now(),
        leftAt: null,
      });
      // Its one slot is filled, so the runner's role closes and leaves the page.
      expect(await memory.roleRepository.get(film.id, runner.id)).toMatchObject({
        status: 'closed',
        version: runner.version + 1,
      });
      expect((await memory.terms.get(ada, film.id, 1)).status).toBe('cancelled');
      const payload = {
        applicationId: application.id,
        applicantId: linus.userId,
        roleId: runner.id,
        roleTitle: 'Runner',
      };
      expect(events('application.accepted')).toEqual([
        {
          type: 'application.accepted',
          actorId: ada.userId,
          audience: { kind: 'owners' },
          payload,
        },
      ]);
      expect(events('member.')).toEqual([
        {
          type: 'member.joining',
          actorId: ada.userId,
          audience: { kind: 'everyone' },
          payload: {
            membershipId: membership!.id,
            userId: linus.userId,
            applicationId: application.id,
            roleId: runner.id,
          },
        },
      ]);
      expect(events('role.closed')).toEqual([
        {
          type: 'role.closed',
          actorId: ada.userId,
          audience: { kind: 'everyone' },
          payload: { roleId: runner.id, title: 'Runner' },
        },
      ]);
    });

    it('fills a role slot by slot, and takes nobody once every slot is filled', async () => {
      const crew = await memory.roles.create(ada, film.id, {
        title: 'Crew',
        pay: { kind: 'credit' },
        slots: 2,
        videoRequired: false,
      });
      const barbara = await signIn('barbara');
      const applied = [];
      for (const actor of [linus, alan, barbara]) {
        applied.push(
          (await memory.applications.apply(actor, token, { roleId: crew.id })).application,
        );
      }

      await memory.applications.accept(ada, film.id, applied[0]!.id);
      expect((await memory.roleRepository.get(film.id, crew.id))?.status).toBe('open');
      await memory.applications.accept(ada, film.id, applied[1]!.id);
      expect((await memory.roleRepository.get(film.id, crew.id))?.status).toBe('closed');
      await expect(memory.applications.accept(ada, film.id, applied[2]!.id)).rejects.toMatchObject({
        code: 'role_full',
      });
      expect(await membershipOf(barbara)).toBeNull();
      // A slot comes free when someone picked for it leaves: the closed role still takes them.
      await memory.members.leave(alan, film.id);
      const review = await memory.applications.accept(ada, film.id, applied[2]!.id);
      expect(review.application.status).toBe('accepted');
    });

    it('takes someone who applied before the role closed, while it has a slot left', async () => {
      const { application } = await memory.applications.apply(linus, token, forEditor());
      await memory.roles.close(ada, film.id, editor.id);

      await memory.applications.accept(ada, film.id, application.id);

      expect(await membershipOf(linus)).toMatchObject({ role: 'joining', roleId: editor.id });
      // Closed already: nothing more to close.
      expect(events('role.closed')).toHaveLength(1);
    });

    it('brings someone who left back on their old row', async () => {
      const left = await addMember(memory, film.id, linus.userId);
      await memory.members.leave(linus, film.id);
      const { application } = await memory.applications.apply(linus, token, {
        roleId: runner.id,
      });

      await memory.applications.accept(ada, film.id, application.id);

      expect(await membershipOf(linus)).toEqual({
        ...left,
        role: 'joining',
        roleId: runner.id,
        joinedAt: clock.now(),
      });
    });

    it('is for owners in the web app, on an open application, with room in the project', async () => {
      const { application } = await memory.applications.apply(linus, token, forEditor());
      for (const [actor, code] of [
        [grace, 'not_allowed'],
        [agent(ada), 'agent_not_allowed'],
        [alan, 'project_not_found'],
      ] as const) {
        await expect(
          memory.applications.accept(actor, film.id, application.id),
        ).rejects.toMatchObject({ code });
      }

      // In the project already, by an invitation say.
      await addMember(memory, film.id, linus.userId, 'joining');
      await expect(memory.applications.accept(ada, film.id, application.id)).rejects.toMatchObject({
        code: 'already_member',
        message: 'They are in this project already.',
      });
      await memory.members.leave(linus, film.id);

      // A full project.
      const others = await memory.membershipRepository.count(film.id);
      for (let n = others; n < MAX_MEMBERS; n += 1) {
        const extra = await signIn(`extra${String(n)}`);
        await addMember(memory, film.id, extra.userId);
      }
      await expect(memory.applications.accept(ada, film.id, application.id)).rejects.toMatchObject({
        code: 'project_full',
      });
      expect(await membershipOf(linus)).toBeNull();

      const declined = (await memory.applications.apply(alan, token, { roleId: runner.id }))
        .application;
      await memory.applications.decline(ada, film.id, declined.id);
      await expect(memory.applications.accept(ada, film.id, declined.id)).rejects.toMatchObject({
        code: 'application_closed',
      });
    });

    it('refuses an applicant whose account is gone', async () => {
      const { application } = await memory.applications.apply(linus, token, forEditor());
      const user = await identity.users.get(linus.userId);
      identity.store.table<User>('users').set(linus.userId, { ...user!, deletedAt: clock.now() });

      await expect(memory.applications.accept(ada, film.id, application.id)).rejects.toMatchObject({
        code: 'applicant_gone',
      });
      expect(await membershipOf(linus)).toBeNull();
    });
  });

  describe('a deleted account (#58)', () => {
    it('withdraws their open applications and deletes their files, and tells the owners', async () => {
      const reel = await uploadFor(linus);
      const sent = await memory.applications.apply(
        linus,
        token,
        forEditor({ assetIds: [reel.id] }),
      );
      const alans = await memory.applications.apply(alan, token, { roleId: runner.id });
      clock.advance({ minutes: 1 });

      await identity.unitOfWork.run(() => memory.applications.forgetApplicant(linus.userId));

      expect(await memory.applicationRepository.get(sent.application.id)).toMatchObject({
        status: 'withdrawn',
        decidedAt: clock.now(),
        decidedBy: linus.userId,
      });
      expect(await memory.assetRepository.getApplicationFile(film.id, reel.id)).toBeNull();
      expect(await memory.assetRepository.applicationFiles(sent.application.id)).toEqual([]);
      expect(events('application.withdrawn')).toEqual([
        {
          type: 'application.withdrawn',
          actorId: linus.userId,
          audience: { kind: 'owners' },
          payload: expect.objectContaining({ applicationId: sent.application.id }) as unknown,
        },
      ]);
      // Anyone else's is theirs.
      expect(await memory.applicationRepository.get(alans.application.id)).toMatchObject({
        status: 'open',
      });

      // A second delivery of the event finds nothing open.
      await identity.unitOfWork.run(() => memory.applications.forgetApplicant(linus.userId));
      expect(events('application.withdrawn')).toHaveLength(1);
    });
  });

  describe('profiles', () => {
    it('lets owners see an applicant’s profile while their application is open', async () => {
      await identity.users.saveProfile({
        ...(await identity.users.get(linus.userId))!,
        handle: 'linus',
      });
      await expect(identity.profiles.creator(ada, 'linus')).rejects.toMatchObject({
        code: 'creator_not_found',
      });

      const { application } = await memory.applications.apply(linus, token, {
        roleId: runner.id,
      });
      expect((await identity.profiles.creator(ada, 'linus')).id).toBe(linus.userId);
      // Not a member who isn't an owner.
      await expect(identity.profiles.creator(grace, 'linus')).rejects.toMatchObject({
        code: 'creator_not_found',
      });

      await memory.applications.decline(ada, film.id, application.id);
      await expect(identity.profiles.creator(ada, 'linus')).rejects.toMatchObject({
        code: 'creator_not_found',
      });
    });
  });
});
