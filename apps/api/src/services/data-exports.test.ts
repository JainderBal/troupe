import { beforeEach, describe, expect, it } from 'vitest';
import { DATA_EXPORT_STALE_MS, DATA_EXPORT_TTL_MS } from '../domain/data-exports.js';
import type { Project } from '../domain/projects.js';
import type { Actor } from '../domain/users.js';
import { registerJobs } from '../jobs/definition.js';
import { buildDataExportJob } from '../jobs/privacy.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import { TEST_WEB_ORIGIN } from '../testing/web-origin.js';

/** Every part of an archive, in the order it has them. */
const PARTS = [
  'format',
  'exportedAt',
  'about',
  'profile',
  'notificationPreferences',
  'memberships',
  'applications',
  'messages',
  'tasks',
  'submissions',
  'settleUps',
  'contributions',
  'earnings',
  'transfers',
  'credits',
  'agentTokens',
  'securityEvents',
];

interface Archive {
  readonly profile: Record<string, unknown>;
  readonly memberships: Record<string, unknown>[];
  readonly messages: Record<string, unknown>[];
  readonly tasks: Record<string, unknown>[];
  readonly agentTokens: Record<string, unknown>[];
  readonly securityEvents: Record<string, unknown>[];
  readonly [part: string]: unknown;
}

describe('DataExportService', () => {
  let clock: FixedClock;
  let logger: MemoryLogger;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  let ada: Actor;
  let grace: Actor;
  let spring: Project;

  beforeEach(async () => {
    clock = new FixedClock('2027-02-01T10:00:00.000Z');
    logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace] = [await signIn('ada'), await signIn('grace')];
    ({ project: spring } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await registerJobs(
      memory.privacyJobs,
      [buildDataExportJob],
      stubJobServices({ dataExports: memory.dataExports }),
    );
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const agent = (actor: Actor): Actor => ({ ...actor, via: 'claude_code' });

  /** Hands every event recorded since the last call to the security log, as its consumer would. */
  async function relay(): Promise<void> {
    for (const event of await memory.relayActivity()) {
      await memory.unitOfWork.run(() => memory.securityEvents.record(event));
    }
  }

  async function archiveOf(actor: Actor, exportId: string): Promise<Archive> {
    const { archive } = await memory.dataExports.download(actor, exportId);
    return JSON.parse(archive) as Archive;
  }

  const states = async (actor: Actor) =>
    (await memory.dataExports.list(actor)).map(({ state }) => state);

  it('gathers everything about the person into one archive, ready for a week', async () => {
    await addMember(memory, spring.id, grace.userId);
    const [general] = await memory.chat.channels(ada, spring.id);
    await memory.chat.post(ada, spring.id, general!.channel.id, { body: 'Cut 1 is up' });
    await memory.chat.post(grace, spring.id, general!.channel.id, { body: "Grace's own note" });
    await memory.tasks.create(ada, spring.id, {
      title: 'Edit the trailer',
      assigneeId: ada.userId,
    });
    const { secret } = await memory.agentTokens.create(ada, { name: 'Laptop' });
    clock.advance({ minutes: 1 });

    const asked = await memory.dataExports.request(ada);
    await relay();

    expect(asked).toMatchObject({ state: 'pending', dataExport: { readyAt: null, bytes: null } });
    expect(await states(ada)).toEqual(['pending']);
    await expect(memory.dataExports.download(ada, asked.dataExport.id)).rejects.toMatchObject({
      code: 'data_export_not_ready',
    });

    clock.advance({ minutes: 2 });
    expect(await memory.privacyJobs.drain()).toMatchObject({ completed: 1, failed: 0 });

    const { archive: text, filename } = await memory.dataExports.download(ada, asked.dataExport.id);
    expect(filename).toBe('troupe-data-2027-02-01.json');
    const archive = JSON.parse(text) as Archive;
    expect(Object.keys(archive)).toEqual(PARTS);
    expect(archive).toMatchObject({
      format: 'troupe-export/1',
      exportedAt: '2027-02-01T10:03:00.000Z',
      profile: { id: ada.userId, displayName: 'ada', email: 'ada@dev.troupe.localhost' },
      memberships: [{ projectId: spring.id, projectTitle: 'Spring launch', role: 'owner' }],
      messages: [{ projectTitle: 'Spring launch', body: 'Cut 1 is up', via: 'web' }],
      tasks: [{ projectTitle: 'Spring launch', title: 'Edit the trailer' }],
      agentTokens: [{ name: 'Laptop', revokedAt: null }],
      securityEvents: [{ type: 'agent_token.created' }, { type: 'data_export.requested' }],
      applications: [],
      credits: [],
    });
    expect(archive.messages).toHaveLength(1);
    // Never a secret, and nobody else's own words or address.
    expect(text).not.toContain(secret);
    expect(text).not.toContain(secret.slice(4));
    expect(text).not.toContain('hash');
    expect(text).not.toContain("Grace's own note");
    expect(text).not.toContain('grace@');

    const [ready] = await memory.dataExports.list(ada);
    expect(ready).toEqual({
      state: 'ready',
      dataExport: {
        ...asked.dataExport,
        status: 'ready',
        bytes: Buffer.byteLength(text),
        readyAt: clock.now(),
        expiresAt: new Date(clock.now().getTime() + DATA_EXPORT_TTL_MS),
      },
    });

    // The email sends them to the page, never to the file.
    const [mail, ...more] = await memory.mail.email.mailbox();
    expect(more).toEqual([]);
    expect(mail).toMatchObject({ to: 'ada@dev.troupe.localhost', template: 'data-export-ready' });
    expect(mail?.text).toContain(`${TEST_WEB_ORIGIN}/settings/data`);
    expect(mail?.text).toContain('2027-02-08 10:03 UTC');
    expect(mail?.text).not.toContain(asked.dataExport.id);

    clock.advance({ ms: DATA_EXPORT_TTL_MS });
    expect(await states(ada)).toEqual(['expired']);
    await expect(memory.dataExports.download(ada, asked.dataExport.id)).rejects.toMatchObject({
      code: 'data_export_expired',
    });
  });

  it("is the person's own, in the web app: never their Claude's, never anyone else's", async () => {
    const { dataExport } = await memory.dataExports.request(ada);
    await memory.privacyJobs.drain();

    for (const refused of [
      memory.dataExports.request(agent(ada)),
      memory.dataExports.list(agent(ada)),
      memory.dataExports.download(agent(ada), dataExport.id),
    ]) {
      await expect(refused).rejects.toMatchObject({ code: 'agent_not_allowed' });
    }
    for (const exportId of [dataExport.id, 'not-an-id']) {
      await expect(memory.dataExports.download(grace, exportId)).rejects.toMatchObject({
        code: 'data_export_not_found',
      });
    }
    expect(await memory.dataExports.list(grace)).toEqual([]);
    expect((await archiveOf(ada, dataExport.id)).profile).toMatchObject({ displayName: 'ada' });
  });

  it('makes one at a time, and lets one go that is still not made after an hour', async () => {
    const first = await memory.dataExports.request(ada);
    await expect(memory.dataExports.request(ada)).rejects.toMatchObject({
      code: 'data_export_in_progress',
    });
    // Someone else's is theirs alone.
    await expect(memory.dataExports.request(grace)).resolves.toMatchObject({ state: 'pending' });

    clock.advance({ ms: DATA_EXPORT_STALE_MS });
    expect(await states(ada)).toEqual(['failed']);
    await expect(memory.dataExports.download(ada, first.dataExport.id)).rejects.toMatchObject({
      code: 'data_export_failed',
    });
    const second = await memory.dataExports.request(ada);

    expect(await states(ada)).toEqual(['pending', 'failed']);
    expect(second.dataExport.id).not.toBe(first.dataExport.id);
  });

  it('builds an export once, and none for someone Troupe no longer knows', async () => {
    const { dataExport } = await memory.dataExports.request(ada);

    await memory.dataExports.build(dataExport.id);
    const [kept] = await memory.dataExports.list(ada);
    clock.advance({ minutes: 5 });
    await memory.dataExports.build(dataExport.id);
    await memory.dataExports.build('00000000-0000-7000-8000-000000000000');

    expect(await memory.dataExports.list(ada)).toEqual([kept]);
    expect(await memory.mail.email.mailbox()).toHaveLength(1);
    expect(logger.entries.filter(({ message }) => message === 'data export ready')).toHaveLength(1);
  });

  it('records each request in the security log, and logs no address', async () => {
    const { dataExport } = await memory.dataExports.request(ada);
    await relay();
    await memory.privacyJobs.drain();

    const { items } = await memory.securityEvents.list(ada, { limit: 10 });
    expect(items.map(({ event }) => [event.type, event.details])).toEqual([
      ['data_export.requested', { exportId: dataExport.id }],
    ]);
    expect(JSON.stringify(logger.entries)).not.toContain('@dev.troupe.localhost');
  });

  it("deletes a person's exports, and only theirs", async () => {
    await memory.dataExports.request(ada);
    await memory.dataExports.request(grace);
    await memory.privacyJobs.drain();

    await memory.dataExports.forgetUser(ada.userId);

    expect(await memory.dataExports.list(ada)).toEqual([]);
    expect(await states(grace)).toEqual(['ready']);
  });
});
