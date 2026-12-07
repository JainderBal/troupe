import { describe, expect, it } from 'vitest';
import {
  advancedMarker,
  byProjectAndKind,
  type ChannelUnread,
  comparePositions,
  isUnread,
  markerPosition,
  type ReadMarker,
  summarizeUnread,
} from './reads.js';

const ADA = '00000000-0000-7000-8000-000000000002';
const GRACE = '00000000-0000-7000-8000-000000000003';
const JOINED = new Date('2026-03-01T09:00:00.000Z');

function at(minutes: number): Date {
  return new Date(JOINED.getTime() + minutes * 60_000);
}

function id(n: number): string {
  return `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

function marker(minutes: number, messageId: string): ReadMarker {
  return {
    userId: ADA,
    projectId: id(0xaa),
    channelId: id(0xbb),
    lastReadMessageId: messageId,
    lastReadMessageAt: at(minutes),
    updatedAt: at(60),
  };
}

describe('comparePositions', () => {
  it('orders by time, then by id', () => {
    const position = (minutes: number, n: number) => ({ createdAt: at(minutes), id: id(n) });
    expect(comparePositions(position(1, 9), position(2, 1))).toBeLessThan(0);
    expect(comparePositions(position(2, 1), position(2, 2))).toBeLessThan(0);
    expect(comparePositions(position(2, 2), position(2, 1))).toBeGreaterThan(0);
    expect(comparePositions(position(2, 2), position(2, 2))).toBe(0);
  });
});

describe('advancedMarker', () => {
  it('moves forward, and never back', () => {
    const first = marker(1, id(1));
    const later = marker(2, id(2));
    const tiedLater = marker(2, id(3));

    expect(advancedMarker(null, first)).toEqual(first);
    expect(advancedMarker(first, later)).toEqual(later);
    expect(advancedMarker(later, tiedLater)).toEqual(tiedLater);
    expect(advancedMarker(tiedLater, later)).toEqual(tiedLater);
    expect(advancedMarker(later, first)).toEqual(later);
    expect(advancedMarker(later, { ...later, updatedAt: at(90) })).toEqual(later);
    expect(markerPosition(later)).toEqual({ createdAt: at(2), id: id(2) });
  });
});

describe('isUnread', () => {
  const message = {
    id: id(5),
    createdAt: at(5),
    authorId: GRACE,
    via: 'web' as const,
    deletedAt: null,
  };
  const reader = { userId: ADA, joinedAt: JOINED, marker: null };

  it("counts others' messages after the marker, and since joining without one", () => {
    expect(isUnread(message, reader)).toBe(true);
    expect(isUnread(message, { ...reader, marker: { createdAt: at(4), id: id(9) } })).toBe(true);
    expect(isUnread(message, { ...reader, marker: { createdAt: at(5), id: id(4) } })).toBe(true);
    expect(isUnread(message, { ...reader, marker: { createdAt: at(5), id: id(5) } })).toBe(false);
    expect(isUnread(message, { ...reader, marker: { createdAt: at(6), id: id(1) } })).toBe(false);
  });

  it('leaves out what was said before the reader joined', () => {
    expect(isUnread(message, { ...reader, joinedAt: at(5) })).toBe(true);
    expect(isUnread(message, { ...reader, joinedAt: at(6) })).toBe(false);
  });

  it("leaves out deleted messages and the reader's own typing, but not their Claude Code's", () => {
    expect(isUnread({ ...message, deletedAt: at(7) }, reader)).toBe(false);
    expect(isUnread({ ...message, authorId: ADA }, reader)).toBe(false);
    expect(isUnread({ ...message, authorId: ADA, via: 'claude_code' }, reader)).toBe(true);
    expect(isUnread({ ...message, authorId: null, via: 'system' }, reader)).toBe(true);
  });
});

describe('byProjectAndKind', () => {
  it("lists a project's channel, then the lane, then threads, project by project", () => {
    const row = (projectId: string, kind: ChannelUnread['kind'], channelId: string) => ({
      projectId,
      channelId,
      kind,
      taskId: null,
      unread: 1,
      mentions: 0,
    });
    const rows = [
      row(id(2), 'project', id(20)),
      row(id(1), 'task', id(12)),
      row(id(1), 'task', id(11)),
      row(id(1), 'lane', id(13)),
      row(id(1), 'project', id(14)),
    ];
    expect([...rows].sort(byProjectAndKind).map(({ channelId }) => channelId)).toEqual([
      id(14),
      id(13),
      id(11),
      id(12),
      id(20),
    ]);
  });
});

describe('summarizeUnread', () => {
  const row = (projectId: string, kind: ChannelUnread['kind'], n: number, mentions = 0) => ({
    projectId,
    channelId: id(n),
    kind,
    taskId: null,
    unread: n,
    mentions,
  });

  it('groups channels by project, in order, with the sums', () => {
    const later = row(id(2), 'project', 4, 1);
    const thread = row(id(1), 'task', 3, 2);
    const general = row(id(1), 'project', 1);

    expect(summarizeUnread([later, thread, general])).toEqual({
      unread: 8,
      mentions: 3,
      projects: [
        { projectId: id(1), unread: 4, mentions: 2, channels: [general, thread] },
        { projectId: id(2), unread: 4, mentions: 1, channels: [later] },
      ],
    });
  });

  it('sums to nothing when all is read', () => {
    expect(summarizeUnread([])).toEqual({ unread: 0, mentions: 0, projects: [] });
  });
});
