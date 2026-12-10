import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { InvalidState } from '../domain/errors.js';
import {
  type ChecklistItem,
  type ChecklistItemFields,
  MAX_CHECKLIST_ITEMS,
  type OpsInput,
} from '../domain/ops.js';
import type { Project } from '../domain/projects.js';
import type { Task } from '../domain/tasks.js';
import type { Actor } from '../domain/users.js';
import type { OutboxEvent } from '../repositories/outbox.js';
import { FixedClock } from '../testing/fixed-clock.js';
import { createMemoryIdentity, type MemoryIdentity, signedInAs } from '../testing/identity.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { addMember, createMemoryProjects, type MemoryProjects } from '../testing/projects.js';
import { SequentialIds } from '../testing/sequential-ids.js';
import type { NewChecklistItemInput } from './ops.js';

describe('OpsService', () => {
  let clock: FixedClock;
  let identity: MemoryIdentity;
  let memory: MemoryProjects;
  /** Owns the project. */
  let ada: Actor;
  /** Members: Grace made the venue task. */
  let grace: Actor;
  let alan: Actor;
  /** Not in it. */
  let linus: Actor;
  let project: Project;
  let venue: Task;

  beforeEach(async () => {
    clock = new FixedClock('2026-02-01T10:00:00.000Z');
    const logger = new MemoryLogger();
    const ids = new SequentialIds();
    identity = createMemoryIdentity({ clock, ids, logger });
    memory = createMemoryProjects(identity, { clock, ids, logger });
    [ada, grace, alan, linus] = [
      await signIn('ada'),
      await signIn('grace'),
      await signIn('alan'),
      await signIn('linus'),
    ];
    ({ project } = await memory.projects.create(ada, { title: 'Spring launch' }));
    await addMember(memory, project.id, grace.userId);
    await addMember(memory, project.id, alan.userId);
    venue = await memory.tasks.create(grace, project.id, { title: 'Book the venue', kind: 'ops' });
  });

  async function signIn(name: string): Promise<Actor> {
    const result = await identity.identity.authenticate(new Headers(signedInAs(name)));
    if (!result.ok) throw new Error(`could not sign ${name} in`);
    return result.actor;
  }

  const details: OpsInput = {
    category: 'venue',
    vendor: {
      name: ' The Old Mill ',
      email: 'Bookings@OldMill.example',
      phone: '+44 20 7946 0958',
    },
    budgetNote: 'Up to £800, through shared costs.',
  };

  function set(actor: Actor, input: OpsInput = details, version?: number) {
    return memory.ops.setDetails(actor, project.id, venue.id, version ?? venue.version, input);
  }

  function add(actor: Actor, text: string, extra: Partial<NewChecklistItemInput> = {}) {
    return memory.ops.addItem(actor, project.id, venue.id, { text, ...extra });
  }

  function change(actor: Actor, item: ChecklistItem, fields: ChecklistItemFields) {
    return memory.ops.changeItem(actor, project.id, item.taskId, item.id, item.version, fields);
  }

  function move(actor: Actor, item: ChecklistItem, afterId: string | null) {
    return memory.ops.moveItem(actor, project.id, item.taskId, item.id, { afterId });
  }

  async function checklist(task: Task = venue): Promise<string[]> {
    const ops = await memory.ops.get(ada, project.id, task.id);
    return ops.checklist.map(({ text }) => text);
  }

  function events(prefix: string) {
    return [...identity.store.table<OutboxEvent>('outbox_events').values()]
      .filter(({ type }) => type.startsWith(prefix))
      .map(({ type, actorId, payload }) => ({ type, actorId, payload }));
  }

  describe('get', () => {
    it('shows a new ops task with no details and an empty checklist, to members only', async () => {
      expect(await memory.ops.get(alan, project.id, venue.id)).toEqual({
        task: venue,
        details: null,
        checklist: [],
      });
      await expect(memory.ops.get(linus, project.id, venue.id)).rejects.toMatchObject({
        code: 'project_not_found',
      });
      for (const taskId of [randomUUID(), 'not-an-id']) {
        await expect(memory.ops.get(ada, project.id, taskId)).rejects.toMatchObject({
          code: 'task_not_found',
        });
      }
    });

    it('refuses every ops call on a work task with a 409', async () => {
      const cut = await memory.tasks.create(grace, project.id, { title: 'Cut the trailer' });
      const calls = [
        () => memory.ops.get(grace, project.id, cut.id),
        () => memory.ops.setDetails(grace, project.id, cut.id, cut.version, details),
        () => memory.ops.addItem(grace, project.id, cut.id, { text: 'Rough cut' }),
        () => memory.ops.changeItem(grace, project.id, cut.id, randomUUID(), 1, { done: true }),
        () => memory.ops.moveItem(grace, project.id, cut.id, randomUUID(), { afterId: null }),
        () => memory.ops.deleteItem(grace, project.id, cut.id, randomUUID()),
      ];
      for (const call of calls) {
        const error: unknown = await call().catch((failure: unknown) => failure);
        expect(error).toBeInstanceOf(InvalidState);
        expect(error).toMatchObject({ code: 'task_not_ops' });
      }
    });
  });

  describe('setDetails', () => {
    it("sets the details as a new version of the task, and says so without the vendor's contact", async () => {
      clock.advance({ minutes: 1 });
      const result = await set(grace);

      const updated = { ...venue, updatedAt: clock.now(), version: 2 };
      expect(result).toEqual({
        task: updated,
        details: {
          taskId: venue.id,
          projectId: project.id,
          category: 'venue',
          vendor: {
            name: 'The Old Mill',
            email: 'bookings@oldmill.example',
            phone: '+44 20 7946 0958',
            url: null,
          },
          budgetNote: 'Up to £800, through shared costs.',
          updatedBy: grace.userId,
          updatedAt: clock.now(),
        },
        checklist: [],
      });
      expect(await memory.tasks.get(ada, project.id, venue.id)).toEqual(updated);
      expect(await memory.ops.get(alan, project.id, venue.id)).toEqual(result);
      const said = events('task.ops_changed');
      expect(said).toEqual([
        {
          type: 'task.ops_changed',
          actorId: grace.userId,
          payload: {
            taskId: venue.id,
            title: 'Book the venue',
            category: 'venue',
            fields: ['category', 'vendor', 'budgetNote'],
          },
        },
      ]);
      expect(JSON.stringify(said)).not.toMatch(/mill|7946|£800/i);
    });

    it('changes nothing when the details are as they are', async () => {
      const unset = await set(grace, { category: null, vendor: { name: ' ' }, budgetNote: '' });
      expect(unset).toEqual({ task: venue, details: null, checklist: [] });

      const first = await set(grace);
      clock.advance({ minutes: 1 });
      expect(await set(ada, details, first.task.version)).toEqual(first);
      expect(events('task.ops_changed')).toHaveLength(1);

      const second = await set(ada, { ...details, category: 'other' }, first.task.version);
      expect(second.task.version).toBe(3);
      expect(second.details).toMatchObject({ category: 'other', updatedBy: ada.userId });
      expect(events('task.ops_changed').at(-1)?.payload).toMatchObject({ fields: ['category'] });
    });

    it('refuses a change made against an old version of the task with a 412', async () => {
      await set(grace);
      await expect(set(ada, { ...details, category: 'other' }, 1)).rejects.toMatchObject({
        code: 'stale_version',
        details: { currentVersion: 2 },
      });
    });

    it("lets the task's creator, assignee and owners set them, and no other member", async () => {
      await expect(set(alan)).rejects.toMatchObject({ code: 'not_allowed' });
      await expect(set(linus)).rejects.toMatchObject({ code: 'project_not_found' });

      const byOwner = await set(ada);
      const assigned = await memory.tasks.update(grace, project.id, venue.id, 2, {
        assigneeId: alan.userId,
      });
      const byAssignee = await set(alan, { ...details, budgetNote: null }, assigned.version);
      expect([byOwner.task.version, byAssignee.task.version]).toEqual([2, 4]);
    });

    it('refuses details that break the rules, each one named', async () => {
      await expect(
        set(grace, { ...details, vendor: { email: 'nope', url: 'http://mill.example' } }),
      ).rejects.toMatchObject({
        code: 'ops_invalid',
        fieldErrors: [
          { path: 'vendor.email', code: 'email_invalid' },
          { path: 'vendor.url', code: 'url_not_https' },
        ],
      });
    });

    it('keeps the details and checklist out of sight while the task is work', async () => {
      const shown = await set(grace);
      await add(grace, 'Call three venues');
      const work = await memory.tasks.update(grace, project.id, venue.id, 2, { kind: 'work' });
      await expect(memory.ops.get(grace, project.id, venue.id)).rejects.toMatchObject({
        code: 'task_not_ops',
      });

      const back = await memory.tasks.update(grace, project.id, venue.id, work.version, {
        kind: 'ops',
      });
      expect(await memory.ops.get(grace, project.id, venue.id)).toMatchObject({
        task: back,
        details: shown.details,
        checklist: [{ text: 'Call three venues' }],
      });
    });
  });

  describe('checklist', () => {
    it('adds items at the end, not yet done, and says so', async () => {
      const call = await add(grace, '  Call three\nvenues ');
      clock.advance({ minutes: 1 });
      const sign = await add(ada, 'Sign the contract', { assigneeId: alan.userId });

      expect(call).toEqual({
        id: call.id,
        projectId: project.id,
        taskId: venue.id,
        text: 'Call three venues',
        done: false,
        doneBy: null,
        doneAt: null,
        assigneeId: null,
        rank: 'i',
        createdBy: grace.userId,
        createdAt: new Date('2026-02-01T10:00:00.000Z'),
        updatedAt: new Date('2026-02-01T10:00:00.000Z'),
        version: 1,
      });
      expect(sign).toMatchObject({ rank: 'j', assigneeId: alan.userId, createdAt: clock.now() });
      expect(await checklist()).toEqual(['Call three venues', 'Sign the contract']);
      expect(events('checklist.')).toEqual([
        {
          type: 'checklist.item_added',
          actorId: grace.userId,
          payload: {
            taskId: venue.id,
            title: 'Book the venue',
            itemId: call.id,
            text: 'Call three venues',
            assigneeId: null,
            done: false,
          },
        },
        {
          type: 'checklist.item_added',
          actorId: ada.userId,
          payload: expect.objectContaining({ itemId: sign.id, assigneeId: alan.userId }) as unknown,
        },
      ]);
      // The task itself is as it was: its checklist has versions of its own.
      expect(await memory.tasks.get(ada, project.id, venue.id)).toEqual(venue);
    });

    it('refuses an item for someone outside the project, and one past the limit', async () => {
      const joining = await signIn('barbara');
      // Someone still joining (#94) takes work once the terms that name them are agreed.
      await addMember(memory, project.id, joining.userId, 'joining');
      for (const assigneeId of [linus.userId, 'nobody', joining.userId]) {
        await expect(add(grace, 'Call the venue', { assigneeId })).rejects.toMatchObject({
          code: 'checklist_item_invalid',
          fieldErrors: [{ path: 'assigneeId', code: 'not_a_member' }],
        });
      }
      await expect(add(grace, ' ')).rejects.toMatchObject({
        fieldErrors: [{ path: 'text', code: 'text_empty' }],
      });

      for (let step = 1; step <= MAX_CHECKLIST_ITEMS; step += 1) await add(grace, `Step ${step}`);
      await expect(add(grace, 'One more')).rejects.toMatchObject({ code: 'checklist_full' });
      const ranks = (await memory.ops.get(ada, project.id, venue.id)).checklist.map(
        ({ rank }) => rank,
      );
      expect(ranks).toEqual([...ranks].sort());
      expect(new Set(ranks).size).toBe(MAX_CHECKLIST_ITEMS);
    });

    it('lets whoever an item is assigned to check it off and back, recording who and when', async () => {
      const sign = await add(grace, 'Sign the contract', { assigneeId: alan.userId });
      clock.advance({ minutes: 1 });

      const checked = await change(alan, sign, { done: true });
      expect(checked).toEqual({
        ...sign,
        done: true,
        doneBy: alan.userId,
        doneAt: clock.now(),
        updatedAt: clock.now(),
        version: 2,
      });
      const unchecked = await change(alan, checked, { done: false });
      expect(unchecked).toMatchObject({ done: false, doneBy: null, doneAt: null, version: 3 });
      expect(events('checklist.item_').map(({ type, payload }) => [type, payload.fields])).toEqual([
        ['checklist.item_added', undefined],
        ['checklist.item_checked', ['done']],
        ['checklist.item_unchecked', ['done']],
      ]);

      // Everything else about the item stays with whoever may change the task.
      const refused = { code: 'not_allowed' };
      await expect(change(alan, unchecked, { text: 'Sign it' })).rejects.toMatchObject(refused);
      await expect(change(alan, unchecked, { done: true, assigneeId: null })).rejects.toMatchObject(
        refused,
      );
      await expect(move(alan, unchecked, null)).rejects.toMatchObject(refused);
      await expect(
        memory.ops.deleteItem(alan, project.id, venue.id, sign.id),
      ).rejects.toMatchObject(refused);
      await expect(add(alan, 'Another step')).rejects.toMatchObject(refused);
      await expect(change(linus, unchecked, { done: true })).rejects.toMatchObject({
        code: 'project_not_found',
      });
      // Nor may anyone else tick it off.
      const other = await add(grace, 'Pay the deposit');
      await expect(change(alan, other, { done: true })).rejects.toMatchObject(refused);
    });

    it("changes an item's text and assignee as of its version", async () => {
      const call = await add(grace, 'Call three venues');

      const changed = await change(grace, call, {
        text: 'Call two venues',
        assigneeId: alan.userId,
      });
      expect(changed).toMatchObject({
        text: 'Call two venues',
        assigneeId: alan.userId,
        version: 2,
      });
      expect(events('checklist.item_changed')).toEqual([
        {
          type: 'checklist.item_changed',
          actorId: grace.userId,
          payload: expect.objectContaining({
            text: 'Call two venues',
            fields: ['text', 'assigneeId'],
          }) as unknown,
        },
      ]);

      expect(await change(ada, changed, { text: 'Call two venues' })).toEqual(changed);
      await expect(change(ada, call, { text: 'Call one venue' })).rejects.toMatchObject({
        code: 'stale_version',
      });
      await expect(change(ada, changed, { assigneeId: linus.userId })).rejects.toMatchObject({
        fieldErrors: [{ path: 'assigneeId', code: 'not_a_member' }],
      });
      await expect(
        memory.ops.changeItem(ada, project.id, venue.id, randomUUID(), 1, { done: true }),
      ).rejects.toMatchObject({ code: 'checklist_item_not_found' });
      expect(events('checklist.item_changed')).toHaveLength(1);
    });

    it('moves items within the checklist', async () => {
      const [call, visit, sign] = [
        await add(grace, 'Call'),
        await add(grace, 'Visit'),
        await add(grace, 'Sign'),
      ];

      const first = await move(grace, sign, null);
      expect(first).toMatchObject({ version: 2 });
      expect(await checklist()).toEqual(['Sign', 'Call', 'Visit']);
      await move(ada, call, visit.id);
      expect(await checklist()).toEqual(['Sign', 'Visit', 'Call']);
      expect(await move(grace, first, null)).toEqual(first);
      expect(events('checklist.item_moved')).toEqual([
        {
          type: 'checklist.item_moved',
          actorId: grace.userId,
          payload: { taskId: venue.id, itemId: sign.id },
        },
        {
          type: 'checklist.item_moved',
          actorId: ada.userId,
          payload: { taskId: venue.id, itemId: call.id },
        },
      ]);

      const elsewhere = await memory.tasks.create(grace, project.id, {
        title: 'Hire',
        kind: 'ops',
      });
      const lights = await memory.ops.addItem(grace, project.id, elsewhere.id, { text: 'Lights' });
      for (const afterId of [first.id, lights.id, randomUUID()]) {
        await expect(move(grace, first, afterId)).rejects.toMatchObject({
          code: 'checklist_item_invalid',
          fieldErrors: [{ path: 'afterId', code: 'position_invalid' }],
        });
      }
      await expect(
        memory.ops.moveItem(grace, project.id, venue.id, lights.id, { afterId: null }),
      ).rejects.toMatchObject({ code: 'checklist_item_not_found' });
    });

    it('keeps a stable order through random moves, as a model list does', async () => {
      const items = new Map<string, ChecklistItem>();
      let model: string[] = [];
      for (let step = 0; step < 12; step += 1) {
        const item = await add(grace, `Step ${step}`);
        items.set(item.id, item);
        model.push(item.id);
      }
      // A seeded generator, so a failure replays the same way.
      let seed = 20;
      const random = (count: number) => {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        return Math.floor((seed / 2_147_483_648) * count);
      };
      for (let round = 0; round < 200; round += 1) {
        const id = model[random(model.length)]!;
        const rest = model.filter((other) => other !== id);
        const at = random(rest.length + 1);
        const afterId = at === 0 ? null : rest[at - 1]!;
        items.set(id, await move(grace, items.get(id)!, afterId));
        model = [...rest.slice(0, at), id, ...rest.slice(at)];

        const listed = (await memory.ops.get(ada, project.id, venue.id)).checklist;
        expect(listed.map((item) => item.id)).toEqual(model);
      }
    });

    it('deletes an item, and says so', async () => {
      const call = await add(grace, 'Call three venues');
      await add(grace, 'Sign the contract');

      await memory.ops.deleteItem(ada, project.id, venue.id, call.id);
      expect(await checklist()).toEqual(['Sign the contract']);
      expect(events('checklist.item_deleted')).toEqual([
        {
          type: 'checklist.item_deleted',
          actorId: ada.userId,
          payload: expect.objectContaining({
            itemId: call.id,
            text: 'Call three venues',
          }) as unknown,
        },
      ]);
      await expect(memory.ops.deleteItem(ada, project.id, venue.id, call.id)).rejects.toMatchObject(
        { code: 'checklist_item_not_found' },
      );
    });

    it("unassigns a leaver's items, each as a new version, when they leave", async () => {
      const hire = await memory.tasks.create(grace, project.id, { title: 'Hire', kind: 'ops' });
      const [sign, lights, kept] = [
        await add(grace, 'Sign the contract', { assigneeId: alan.userId }),
        await memory.ops.addItem(grace, project.id, hire.id, {
          text: 'Lights',
          assigneeId: alan.userId,
        }),
        await add(grace, 'Pay the deposit', { assigneeId: grace.userId }),
      ];
      clock.advance({ minutes: 1 });

      await memory.members.leave(alan, project.id);

      const listed = (await memory.ops.get(ada, project.id, venue.id)).checklist;
      expect(listed).toEqual([
        { ...sign, assigneeId: null, updatedAt: clock.now(), version: 2 },
        kept,
      ]);
      expect((await memory.ops.get(ada, project.id, hire.id)).checklist).toEqual([
        { ...lights, assigneeId: null, updatedAt: clock.now(), version: 2 },
      ]);
      const unassigned = (task: Task, item: ChecklistItem) => ({
        type: 'checklist.item_changed',
        actorId: alan.userId,
        payload: {
          taskId: task.id,
          title: task.title,
          itemId: item.id,
          text: item.text,
          assigneeId: null,
          done: false,
          fields: ['assigneeId'],
        },
      });
      expect(events('checklist.item_changed')).toEqual([
        unassigned(venue, sign),
        unassigned(hire, lights),
      ]);
    });
  });
});
