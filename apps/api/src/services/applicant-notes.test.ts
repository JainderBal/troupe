import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_APPLICANT_NOTE_LENGTH } from '../domain/applicant-notes.js';
import type { Application } from '../domain/applications.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';

describe('ApplicantNoteService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the film. */
  let ada: Actor;
  /** On the film's team. */
  let grace: Actor;
  /** Applies for its runner's role. */
  let linus: Actor;
  /** Has nothing to do with it. */
  let alan: Actor;
  let film: Project;
  let token: string;
  let runnerId: string;
  let application: Application;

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
    await addMember(memory, film.id, grace.userId);
    runnerId = (
      await memory.roles.create(ada, film.id, {
        title: 'Runner',
        pay: { kind: 'credit' },
        videoRequired: false,
      })
    ).id;
    const { url } = await memory.pages.open(ada, film.id);
    token = (url ?? '').slice(`${TEST_WEB_ORIGIN}/p/`.length);
    ({ application } = await memory.applications.apply(linus, token, { roleId: runnerId }));
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  function events() {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith('applicant_note.'))
      .map(({ type, actorId, via, audience, payload }) => ({
        type,
        actorId,
        via,
        audience,
        payload,
      }));
  }

  it('lets owners keep notes, by hand or through their Claude Code, and read them newest first', async () => {
    const byHand = await memory.applicantNotes.add(ada, film.id, application.id, {
      body: '  Quick to reply.\r\n\n- Ask about **night shoots**  ',
    });
    clock.advance({ minutes: 5 });
    const byClaude = await memory.applicantNotes.add(agent(ada), film.id, application.id, {
      body: 'The answers read well; the video is for Ada to watch.',
    });

    expect(byHand.note).toEqual({
      id: expect.any(String) as string,
      projectId: film.id,
      applicationId: application.id,
      authorId: ada.userId,
      body: 'Quick to reply.\n\n- Ask about **night shoots**',
      via: 'web',
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
    });
    expect(byHand.author).toMatchObject({ id: ada.userId });
    expect(byClaude.note.via).toBe('claude_code');
    const page = await memory.applicantNotes.list(ada, film.id, application.id);
    expect(page).toEqual({ items: [byClaude, byHand], nextCursor: null });
    const first = await memory.applicantNotes.list(agent(ada), film.id, application.id, {
      limit: 1,
    });
    expect(first.items).toEqual([byClaude]);
    expect(
      (
        await memory.applicantNotes.list(ada, film.id, application.id, {
          cursor: first.nextCursor,
        })
      ).items,
    ).toEqual([byHand]);
    expect(events()).toEqual(
      [byHand, byClaude].map(({ note }) => ({
        type: 'applicant_note.added',
        actorId: ada.userId,
        via: note.via,
        audience: { kind: 'owners' },
        payload: { noteId: note.id, applicationId: application.id, applicantId: linus.userId },
      })),
    );
  });

  it('keeps notes on an application whatever became of it', async () => {
    await memory.applications.decline(ada, film.id, application.id);

    await memory.applicantNotes.add(ada, film.id, application.id, { body: 'Maybe next time.' });

    expect((await memory.applicantNotes.list(ada, film.id, application.id)).items).toHaveLength(1);
  });

  it('keeps them from everyone but the owners, and from their Claude Code', async () => {
    await memory.applicantNotes.add(ada, film.id, application.id, { body: 'Strong reel.' });
    const margaret = await signIn('margaret');
    await addMember(memory, film.id, margaret.userId, 'joining');

    for (const [actor, code] of [
      [grace, 'not_allowed'],
      [agent(grace), 'not_allowed'],
      [margaret, 'not_allowed'],
      [agent(margaret), 'not_allowed'],
      // The applicant isn't in the project at all.
      [linus, 'project_not_found'],
      [alan, 'project_not_found'],
    ] as const) {
      await expect(
        memory.applicantNotes.add(actor, film.id, application.id, { body: 'Mine.' }),
      ).rejects.toMatchObject({ code });
      await expect(
        memory.applicantNotes.list(actor, film.id, application.id),
      ).rejects.toMatchObject({ code });
    }
    expect((await memory.applicantNotes.list(ada, film.id, application.id)).items).toHaveLength(1);
  });

  it('never shows an applicant the notes on their own application, even as an owner', async () => {
    await memory.applicantNotes.add(ada, film.id, application.id, { body: 'Strong reel.' });
    await addMember(memory, film.id, linus.userId, 'owner');

    for (const actor of [linus, agent(linus)]) {
      await expect(
        memory.applicantNotes.list(actor, film.id, application.id),
      ).rejects.toMatchObject({ code: 'own_application' });
      await expect(
        memory.applicantNotes.add(actor, film.id, application.id, { body: 'Hire me.' }),
      ).rejects.toMatchObject({ code: 'own_application' });
    }
  });

  it("needs a note, the project's own application, and a project that is not done", async () => {
    await expect(
      memory.applicantNotes.add(ada, film.id, application.id, { body: ' \n ' }),
    ).rejects.toMatchObject({ code: 'note_invalid' });
    await expect(
      memory.applicantNotes.add(ada, film.id, application.id, {
        body: 'x'.repeat(MAX_APPLICANT_NOTE_LENGTH + 1),
      }),
    ).rejects.toMatchObject({ code: 'note_invalid' });
    const { project: album } = await memory.projects.create(ada, { title: 'Album' });
    for (const [projectId, applicationId] of [
      [album.id, application.id],
      [film.id, film.id],
      [film.id, 'not-an-id'],
    ] as const) {
      await expect(
        memory.applicantNotes.add(ada, projectId, applicationId, { body: 'Hm.' }),
      ).rejects.toMatchObject({ code: 'application_not_found' });
      await expect(memory.applicantNotes.list(ada, projectId, applicationId)).rejects.toMatchObject(
        { code: 'application_not_found' },
      );
    }

    await memory.applicantNotes.add(ada, film.id, application.id, { body: 'Before the end.' });
    const current = (await memory.projectRepository.get(film.id))!;
    await memory.projectRepository.update({ ...current, status: 'done' });
    await expect(
      memory.applicantNotes.add(agent(ada), film.id, application.id, { body: 'After.' }),
    ).rejects.toMatchObject({ code: 'project_done' });
    expect((await memory.applicantNotes.list(ada, film.id, application.id)).items).toHaveLength(1);
  });
});
