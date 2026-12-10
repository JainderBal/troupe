import { z } from 'zod';
import { DELETE_IDENTITY_QUEUE } from '../services/account.js';
import { DATA_EXPORT_QUEUE } from '../services/data-exports.js';
import type { EventConsumer } from './consumers.js';
import { defineJob } from './definition.js';

const UserDeletedPayload = z.object({ userId: z.uuid() });

/** Builds the archive of an export someone asked for (#58), and emails them that it is ready. */
export const buildDataExportJob = defineJob({
  name: DATA_EXPORT_QUEUE,
  attempts: 5,
  retryDelaySeconds: 60,
  timeoutSeconds: 300,
  payload: z.object({ exportId: z.uuid() }),
  run: async ({ exportId }, _job, { dataExports }) => {
    await dataExports.build(exportId);
  },
});

/**
 * Deletes, at the identity provider, a person who deleted their account in Troupe (#58): retried
 * for most of a day until the provider answers, so they can never sign in again.
 */
export const deleteIdentityJob = defineJob({
  name: DELETE_IDENTITY_QUEUE,
  attempts: 10,
  retryDelaySeconds: 60,
  timeoutSeconds: 60,
  payload: z.object({ externalUserId: z.string().min(1).max(255) }),
  run: async ({ externalUserId }, _job, { account }) => {
    await account.deleteIdentity(externalUserId);
  },
});

/** Withdraws a deleted account's open applications and deletes their files (#58, §13). */
export const applicationsConsumer: EventConsumer = {
  name: 'applications',
  types: ['user.deleted'],
  handle: async (event, services) => {
    const { userId } = UserDeletedPayload.parse(event.payload);
    await services.applications.forgetApplicant(userId);
  },
};

/** Deletes a deleted account's data exports, archives too (#58, §13). */
export const dataExportsConsumer: EventConsumer = {
  name: 'data-exports',
  types: ['user.deleted'],
  handle: async (event, services) => {
    const { userId } = UserDeletedPayload.parse(event.payload);
    await services.dataExports.forgetUser(userId);
  },
};
