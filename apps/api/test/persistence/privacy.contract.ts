import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DATA_EXPORT_TTL_MS,
  type DataExport,
  pendingExport,
  readyExport,
} from '../../src/domain/data-exports.js';
import {
  doneRequest,
  PRIVACY_REQUEST_TTL_MS,
  type PrivacyRequest,
  pendingPrivacyRequest,
} from '../../src/domain/privacy-requests.js';
import type { DataExportRepository } from '../../src/repositories/data-exports.js';
import type { PrivacyRequestRepository } from '../../src/repositories/privacy-requests.js';
import { type UnitOfWork, UnitOfWorkRequiredError } from '../../src/repositories/unit-of-work.js';
import type { UserRepository } from '../../src/repositories/users.js';

export interface PrivacyHarness {
  readonly exports: DataExportRepository;
  readonly requests: PrivacyRequestRepository;
  readonly unitOfWork: UnitOfWork;
  /** For the people whose exports they are. */
  readonly users: UserRepository;
}

/** Ids that sort as their numbers do. */
function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** A token hash: 64 hex characters, low in entropy. */
function hashOf(n: number): string {
  return n.toString(16).padStart(64, '0');
}

/** The contract every store of exports and privacy requests (#58) passes, each on empty ones. */
export function privacyContract(name: string, create: () => Promise<PrivacyHarness>): void {
  describe(`privacy repository contract (${name})`, () => {
    let harness: PrivacyHarness;
    let grace: string;
    let ada: string;
    const at = new Date('2027-03-02T10:00:00.000Z');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    let sequence = 0x900;
    const nextId = () => id((sequence += 1));

    const run = <T>(work: () => Promise<T>) => harness.unitOfWork.run(work);

    async function user(displayName: string): Promise<string> {
      const userId = randomUUID();
      await harness.users.provision({
        id: userId,
        clerkUserId: `user_${userId}`,
        email: null,
        emailVerified: false,
        displayName,
        avatarUrl: null,
        timezone: 'UTC',
        clerkUpdatedAt: null,
        createdAt: at,
      });
      return userId;
    }

    async function pending(userId: string, createdAt = at): Promise<DataExport> {
      const dataExport = pendingExport(nextId(), userId, createdAt);
      await run(() => harness.exports.insert(dataExport));
      return dataExport;
    }

    async function ready(userId: string, createdAt = at): Promise<DataExport> {
      const asked = await pending(userId, createdAt);
      const done = readyExport(asked, 2, new Date(createdAt.getTime() + 60_000));
      expect(await harness.exports.saveArchive(done, '{}')).toBe(true);
      return done;
    }

    beforeEach(async () => {
      harness = await create();
      grace = await user('Grace');
      ada = await user('Ada');
    });

    describe('data exports', () => {
      it('keeps an export only in a unit of work, and shows it only to its person', async () => {
        const dataExport = pendingExport(nextId(), grace, at);
        await expect(harness.exports.insert(dataExport)).rejects.toThrow(UnitOfWorkRequiredError);
        await run(() => harness.exports.insert(dataExport));

        expect(await harness.exports.get(grace, dataExport.id)).toEqual(dataExport);
        expect(await harness.exports.getById(dataExport.id)).toEqual(dataExport);
        expect(await harness.exports.get(ada, dataExport.id)).toBeNull();
        expect(await harness.exports.get(grace, randomUUID())).toBeNull();
        expect(await harness.exports.archive(dataExport.id)).toBeNull();
      });

      it('saves an archive once, as written, and lists the newest first', async () => {
        const first = await pending(grace, minutes(1));
        const second = await pending(grace, minutes(2));
        await pending(ada, minutes(3));
        // Kept as text, byte for byte: jsonb would reorder the keys and drop the spacing.
        const archive = '{"format":"troupe-export/1","b":1,"a":[2, 3]}';
        const done = readyExport(first, Buffer.byteLength(archive), minutes(4));

        expect(await harness.exports.saveArchive(done, archive)).toBe(true);
        // A second run of the job finds it ready, and changes nothing.
        expect(await harness.exports.saveArchive(readyExport(first, 2, minutes(5)), '{}')).toBe(
          false,
        );

        expect(await harness.exports.get(grace, first.id)).toEqual(done);
        expect(done).toMatchObject({
          status: 'ready',
          readyAt: minutes(4),
          expiresAt: new Date(minutes(4).getTime() + DATA_EXPORT_TTL_MS),
        });
        expect(await harness.exports.archive(first.id)).toBe(archive);
        expect((await harness.exports.listOf(grace)).map(({ id: one }) => one)).toEqual([
          second.id,
          first.id,
        ]);
        expect(await harness.exports.listOf(randomUUID())).toEqual([]);
      });

      it("deletes a person's exports and archives, and no one else's", async () => {
        const graces = await ready(grace);
        await pending(grace);
        const adas = await ready(ada);

        expect(await harness.exports.deleteOf(grace)).toBe(2);
        expect(await harness.exports.listOf(grace)).toEqual([]);
        expect(await harness.exports.archive(graces.id)).toBeNull();
        expect(await harness.exports.get(ada, adas.id)).toEqual(adas);
        expect(await harness.exports.deleteOf(grace)).toBe(0);
      });

      it('purges exports expired by now, and pending ones asked for before a time', async () => {
        const expired = await ready(grace, minutes(0));
        const stillReady = await ready(grace, minutes(10));
        const failed = await pending(ada, minutes(0));
        const building = await pending(ada, minutes(10));
        // The first expires a week and a minute after it was asked for; the second ten later.
        const now = new Date(minutes(1).getTime() + DATA_EXPORT_TTL_MS);

        expect(await harness.exports.purge(now, minutes(10))).toBe(2);

        expect(await harness.exports.getById(expired.id)).toBeNull();
        expect(await harness.exports.getById(failed.id)).toBeNull();
        expect(await harness.exports.getById(stillReady.id)).toEqual(stillReady);
        expect(await harness.exports.getById(building.id)).toEqual(building);
        expect(await harness.exports.purge(now, minutes(10))).toBe(0);
      });
    });

    describe('privacy requests', () => {
      async function asked(
        n: number,
        createdAt = at,
        kind: PrivacyRequest['kind'] = 'export',
      ): Promise<PrivacyRequest> {
        const request = pendingPrivacyRequest(
          nextId(),
          kind,
          `backer${n}@example.com`,
          hashOf(n),
          createdAt,
        );
        await run(() => harness.requests.insert(request));
        return request;
      }

      it('keeps a request only in a unit of work, found by its hash alone', async () => {
        const request = pendingPrivacyRequest(nextId(), 'erase', 'a@example.com', hashOf(1), at);
        await expect(harness.requests.insert(request)).rejects.toThrow(UnitOfWorkRequiredError);
        await run(() => harness.requests.insert(request));

        expect(await harness.requests.byTokenHash(hashOf(1))).toEqual(request);
        expect(request).toMatchObject({
          status: 'pending',
          expiresAt: new Date(at.getTime() + PRIVACY_REQUEST_TTL_MS),
          doneAt: null,
        });
        expect(await harness.requests.byTokenHash(hashOf(2))).toBeNull();
        await expect(
          run(() => harness.requests.byTokenHash(hashOf(1), { forUpdate: true })),
        ).resolves.toEqual(request);
      });

      it('refuses a second request with the same hash', async () => {
        await asked(1);
        const twin = pendingPrivacyRequest(nextId(), 'export', 'b@example.com', hashOf(1), at);
        await expect(run(() => harness.requests.insert(twin))).rejects.toThrow();
      });

      it('saves a request as done, and forgets its address', async () => {
        const request = await asked(1);
        const done = doneRequest(request, minutes(5));
        await expect(harness.requests.update(done)).rejects.toThrow(UnitOfWorkRequiredError);
        await run(() => harness.requests.update(done));

        expect(await harness.requests.byTokenHash(hashOf(1))).toEqual({
          ...request,
          status: 'done',
          email: null,
          doneAt: minutes(5),
        });
      });

      it('purges requests expired unconfirmed, and done ones made before a time', async () => {
        const expired = await asked(1, minutes(0));
        const open = await asked(2, minutes(10));
        const oldDone = await asked(3, minutes(0), 'erase');
        const newDone = await asked(4, minutes(10), 'erase');
        await run(() => harness.requests.update(doneRequest(oldDone, minutes(1))));
        await run(() => harness.requests.update(doneRequest(newDone, minutes(11))));
        const now = new Date(minutes(5).getTime() + PRIVACY_REQUEST_TTL_MS);

        expect(await harness.requests.purge(now, minutes(10))).toBe(2);

        expect(await harness.requests.byTokenHash(expired.tokenHash)).toBeNull();
        expect(await harness.requests.byTokenHash(oldDone.tokenHash)).toBeNull();
        expect(await harness.requests.byTokenHash(open.tokenHash)).toEqual(open);
        expect((await harness.requests.byTokenHash(newDone.tokenHash))?.status).toBe('done');
        expect(await harness.requests.purge(now, minutes(10))).toBe(0);
      });
    });
  });
}
