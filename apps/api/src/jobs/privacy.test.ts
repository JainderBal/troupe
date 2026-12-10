import { describe, expect, it, vi } from 'vitest';
import type { NumberedEvent } from '../domain/events.js';
import type { AccountService } from '../services/account.js';
import type { ApplicationService } from '../services/applications.js';
import type { DataExportService } from '../services/data-exports.js';
import { stubJobServices } from '../testing/jobs.js';
import { EVENT_CONSUMERS, jobsWith } from './index.js';
import {
  applicationsConsumer,
  buildDataExportJob,
  dataExportsConsumer,
  deleteIdentityJob,
} from './privacy.js';

const USER = '00000000-0000-7000-8000-000000000002';
const EXPORT = '00000000-0000-7000-8000-000000000003';

function context(name: string) {
  return { id: 'job-1', name, attempt: 1, signal: new AbortController().signal };
}

function services() {
  const build = vi.fn(() => Promise.resolve());
  const forgetUser = vi.fn(() => Promise.resolve());
  const deleteIdentity = vi.fn(() => Promise.resolve());
  const forgetApplicant = vi.fn(() => Promise.resolve());
  return {
    build,
    forgetUser,
    deleteIdentity,
    forgetApplicant,
    services: stubJobServices({
      dataExports: { build, forgetUser } as unknown as DataExportService,
      account: { deleteIdentity } as unknown as AccountService,
      applications: { forgetApplicant } as unknown as ApplicationService,
    }),
  };
}

const deleted = (payload: object) =>
  ({ type: 'user.deleted', projectId: null, payload }) as unknown as NumberedEvent;

describe('privacy jobs (#58)', () => {
  it('builds an export by its id, and refuses a payload without one', async () => {
    const { build, services: jobServices } = services();

    await buildDataExportJob.handle({ exportId: EXPORT }, context('build'), jobServices);
    expect(build).toHaveBeenCalledWith(EXPORT);

    await expect(
      buildDataExportJob.handle({ exportId: 'nope' }, context('build'), jobServices),
    ).rejects.toThrow();
    expect(build).toHaveBeenCalledTimes(1);
    expect(buildDataExportJob).toMatchObject({ name: 'data-exports.build', attempts: 5 });
  });

  it('deletes a person at the identity provider, retried for most of a day', async () => {
    const { deleteIdentity, services: jobServices } = services();

    await deleteIdentityJob.handle({ externalUserId: 'user_ada' }, context('delete'), jobServices);
    expect(deleteIdentity).toHaveBeenCalledWith('user_ada');

    await expect(
      deleteIdentityJob.handle({ externalUserId: '' }, context('delete'), jobServices),
    ).rejects.toThrow();
    expect(deleteIdentity).toHaveBeenCalledTimes(1);
    expect(deleteIdentityJob).toMatchObject({
      name: 'identity.delete-user',
      attempts: 10,
      retryDelaySeconds: 60,
    });
  });

  it("withdraws a deleted account's applications and deletes its exports", async () => {
    const { forgetApplicant, forgetUser, services: jobServices } = services();

    await applicationsConsumer.handle(deleted({ userId: USER }), jobServices);
    await dataExportsConsumer.handle(deleted({ userId: USER }), jobServices);

    expect(forgetApplicant).toHaveBeenCalledWith(USER);
    expect(forgetUser).toHaveBeenCalledWith(USER);
    // A bug, retried and then failed.
    await expect(applicationsConsumer.handle(deleted({}), jobServices)).rejects.toThrow();
    await expect(dataExportsConsumer.handle(deleted({}), jobServices)).rejects.toThrow();
  });

  it('runs every job and consumer on its own queue', () => {
    for (const consumer of [applicationsConsumer, dataExportsConsumer]) {
      expect(consumer.types).toEqual(['user.deleted']);
      expect(EVENT_CONSUMERS).toContain(consumer);
    }
    expect(jobsWith(EVENT_CONSUMERS).map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        'data-exports.build',
        'identity.delete-user',
        'events.applications',
        'events.data-exports',
      ]),
    );
  });
});
