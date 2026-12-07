import { beforeEach, describe, expect, it } from 'vitest';
import { Conflict, NotFound, PreconditionFailed } from '../../src/domain/errors.js';
import { assertVersion, FIRST_VERSION, nextVersion } from '../../src/domain/versioning.js';
import { UnitOfWorkRequiredError, type UnitOfWork } from '../../src/repositories/unit-of-work.js';
import { SequentialIds } from '../../src/testing/sequential-ids.js';
import type { Sample, SampleRepository } from './sample.js';

export interface SampleHarness {
  readonly repo: SampleRepository;
  readonly uow: UnitOfWork;
}

/**
 * The contract every SampleRepository version passes. `create` returns a fresh, empty harness
 * for each test.
 */
export function sampleRepositoryContract(name: string, create: () => Promise<SampleHarness>): void {
  describe(`SampleRepository contract (${name})`, () => {
    let repo: SampleRepository;
    let uow: UnitOfWork;
    let ids: SequentialIds;
    const at = new Date('2026-02-01T10:00:00.000Z');

    beforeEach(async () => {
      ({ repo, uow } = await create());
      ids = new SequentialIds();
    });

    function sample(overrides: Partial<Sample> = {}): Sample {
      return {
        id: ids.next(),
        name: 'Launch plan',
        counter: 0,
        version: FIRST_VERSION,
        createdAt: at,
        ...overrides,
      };
    }

    it('stores and loads a row', async () => {
      const stored = sample();
      await repo.insert(stored);
      expect(await repo.get(stored.id)).toEqual(stored);
      expect(await repo.get(ids.next())).toBeNull();
    });

    it('hands out copies, never the stored row', async () => {
      const stored = sample();
      await repo.insert(stored);
      const loaded = (await repo.get(stored.id)) as { name: string };
      loaded.name = 'changed without saving';
      expect((await repo.get(stored.id))?.name).toBe('Launch plan');
    });

    it('refuses a duplicate id with Conflict', async () => {
      const stored = sample();
      await repo.insert(stored);
      await expect(repo.insert({ ...stored, name: 'Other' })).rejects.toBeInstanceOf(Conflict);
    });

    it('updates a row, and refuses a missing one with NotFound', async () => {
      const stored = sample();
      await repo.insert(stored);
      await repo.update({ ...stored, name: 'Renamed', counter: 3 });
      expect(await repo.get(stored.id)).toEqual({ ...stored, name: 'Renamed', counter: 3 });
      await expect(repo.update(sample())).rejects.toBeInstanceOf(NotFound);
    });

    it('lists rows oldest first', async () => {
      const first = sample({ name: 'first' });
      const second = sample({ name: 'second' });
      await repo.insert(second);
      await repo.insert(first);
      expect((await repo.list()).map((row) => row.name)).toEqual(['first', 'second']);
    });

    it('locks rows only inside a unit of work', async () => {
      const stored = sample();
      await repo.insert(stored);
      await expect(repo.getForUpdate(stored.id)).rejects.toBeInstanceOf(UnitOfWorkRequiredError);
      expect(await uow.run(() => repo.getForUpdate(stored.id))).toEqual(stored);
      expect(await uow.run(() => repo.getForUpdate(ids.next()))).toBeNull();
    });

    it('commits a unit and returns its value', async () => {
      const stored = sample();
      const result = await uow.run(async () => {
        expect(uow.isActive()).toBe(true);
        await repo.insert(stored);
        return 'done';
      });
      expect(result).toBe('done');
      expect(uow.isActive()).toBe(false);
      expect(await repo.get(stored.id)).toEqual(stored);
    });

    it('rolls back every write when the unit throws', async () => {
      const existing = sample();
      await repo.insert(existing);
      const added = sample();
      const failure = new Error('payment rule broken');

      await expect(
        uow.run(async () => {
          await repo.update({ ...existing, counter: 99 });
          await repo.insert(added);
          throw failure;
        }),
      ).rejects.toBe(failure);

      expect(await repo.get(existing.id)).toEqual(existing);
      expect(await repo.get(added.id)).toBeNull();
    });

    it('joins the outer unit from a nested run', async () => {
      const inner = sample({ name: 'inner' });
      await expect(
        uow.run(async () => {
          await uow.run(async () => {
            expect(uow.isActive()).toBe(true);
            await repo.insert(inner);
          });
          // The nested unit has not committed on its own: the outer throw undoes it.
          throw new Error('outer fails');
        }),
      ).rejects.toThrow('outer fails');
      expect(await repo.get(inner.id)).toBeNull();

      await uow.run(() => uow.run(() => repo.insert(inner)));
      expect(await repo.get(inner.id)).toEqual(inner);
    });

    it('lets exactly one of several edits made against the same version through', async () => {
      const shared = sample();
      await repo.insert(shared);
      const edits = await Promise.allSettled(
        Array.from({ length: 6 }, (_, index) =>
          uow.run(async () => {
            const row = await repo.getForUpdate(shared.id);
            if (!row) throw new Error('missing row');
            assertVersion(row.version, shared.version, 'sample');
            await repo.update({ ...row, name: `edit ${index}`, version: nextVersion(row.version) });
          }),
        ),
      );

      const refused = edits.flatMap((edit) =>
        edit.status === 'rejected' ? [edit.reason as unknown] : [],
      );
      expect(refused).toHaveLength(5);
      for (const reason of refused) {
        expect(reason).toBeInstanceOf(PreconditionFailed);
        expect(reason).toMatchObject({ code: 'stale_version', details: { currentVersion: 2 } });
      }
      const stored = await repo.get(shared.id);
      expect(stored?.version).toBe(2);
      expect(stored?.name).toMatch(/^edit \d$/);
    });

    it('serializes read-modify-write on a locked row', async () => {
      const shared = sample();
      await repo.insert(shared);
      await Promise.all(
        Array.from({ length: 8 }, () =>
          uow.run(async () => {
            const row = await repo.getForUpdate(shared.id);
            if (!row) throw new Error('missing row');
            await repo.update({ ...row, counter: row.counter + 1 });
          }),
        ),
      );
      expect((await repo.get(shared.id))?.counter).toBe(8);
    });
  });
}
