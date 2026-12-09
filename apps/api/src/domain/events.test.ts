import { describe, expect, it } from 'vitest';
import {
  type Audience,
  canSee,
  createEvent,
  type DomainEvent,
  EVENT_CHANNELS,
  InvalidEvent,
  projectStream,
  streamsOf,
  systemActor,
  userStream,
  type Viewer,
} from './events.js';

function event(overrides: Partial<DomainEvent> = {}): DomainEvent {
  return {
    id: 'e1',
    type: 'task.created',
    projectId: 'p1',
    actorId: 'u1',
    via: 'web',
    audience: { kind: 'members' },
    payload: { taskId: 't1' },
    occurredAt: new Date('2026-02-01T10:00:00.000Z'),
    ...overrides,
  };
}

const owner: Viewer = { userId: 'u1', membership: 'owner' };
const member: Viewer = { userId: 'u2', membership: 'member' };
const outsider: Viewer = { userId: 'u3', membership: null };
const joining: Viewer = { userId: 'u4', membership: 'joining' };

describe('createEvent', () => {
  it('accepts a well-formed event as it is', () => {
    const valid = event({ type: 'terms.proposal_accepted' });
    expect(createEvent(valid)).toBe(valid);
  });

  it.each(['task', 'Task.created', 'task.', 'task..created', 'task.created!', '1task.created'])(
    'refuses the type %j',
    (type) => {
      expect(() => createEvent(event({ type }))).toThrow(InvalidEvent);
    },
  );

  it.each<Audience>([{ kind: 'everyone' }, { kind: 'members' }, { kind: 'owners' }])(
    'refuses a %o audience without a project',
    (audience) => {
      expect(() => createEvent(event({ projectId: null, audience }))).toThrow(/has no project/);
    },
  );

  it('removes repeated users and refuses a user audience that names nobody', () => {
    const created = createEvent(
      event({ projectId: null, audience: { kind: 'users', userIds: ['u2', 'u1', 'u2'] } }),
    );
    expect(created.audience).toEqual({ kind: 'users', userIds: ['u2', 'u1'] });
    expect(() => createEvent(event({ audience: { kind: 'users', userIds: [] } }))).toThrow(
      /names none/,
    );
  });
});

describe('canSee', () => {
  const viewers = [owner, member, joining, outsider];

  it('shows member events to owners and members, and owner events to owners only', () => {
    expect(viewers.map((v) => canSee(event(), v))).toEqual([true, true, false, false]);
    const owners = event({ audience: { kind: 'owners' } });
    expect(viewers.map((v) => canSee(owners, v))).toEqual([true, false, false, false]);
  });

  it('shows events for everyone to everyone in the project, joining members too (#94)', () => {
    const everyone = event({ audience: { kind: 'everyone' } });
    expect(viewers.map((v) => canSee(everyone, v))).toEqual([true, true, true, false]);
  });

  it('shows user events to the listed people only, members or not', () => {
    const lane = event({ audience: { kind: 'users', userIds: ['u2', 'u3', 'u4'] } });
    expect(viewers.map((v) => canSee(lane, v))).toEqual([false, true, true, true]);
  });
});

describe('streamsOf', () => {
  it('numbers a project event in its project stream', () => {
    expect(streamsOf(event())).toEqual(['project:p1']);
    expect(projectStream('p1')).toBe('project:p1');
  });

  it('adds the stream of each listed user, once', () => {
    const lane = event({ audience: { kind: 'users', userIds: ['u2', 'u3', 'u2'] } });
    expect(streamsOf(lane)).toEqual(['project:p1', 'user:u2', 'user:u3']);
    expect(streamsOf({ projectId: null, audience: { kind: 'users', userIds: ['u9'] } })).toEqual([
      userStream('u9'),
    ]);
  });
});

describe('event channels', () => {
  it("are a request's channels, and Troupe acting for someone", () => {
    expect(EVENT_CHANNELS).toEqual(['web', 'claude_code', 'system']);
    expect(systemActor('u1')).toEqual({ userId: 'u1', via: 'system' });
  });
});
