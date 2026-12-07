import { describe, expect, it } from 'vitest';
import {
  assertNotDeleted,
  type Channel,
  canSeeChannel,
  channelAudience,
  deletedMessage,
  editedMessage,
  MAX_MENTIONS,
  MAX_MESSAGE_ATTACHMENTS,
  MAX_MESSAGE_LENGTH,
  type Message,
  mentionedHandles,
  messageAssetIds,
  messageOwnership,
  parseMessageBody,
} from './chat.js';
import { DomainError, InvalidState, Validation } from './errors.js';

const AT = new Date('2026-03-01T09:00:00.000Z');
const LATER = new Date('2026-03-01T09:05:00.000Z');
const ADA = '00000000-0000-7000-8000-000000000002';
const GRACE = '00000000-0000-7000-8000-000000000003';

function channel(overrides: Partial<Channel> = {}): Channel {
  return {
    id: '00000000-0000-7000-8000-000000000020',
    projectId: '00000000-0000-7000-8000-0000000000aa',
    kind: 'project',
    taskId: null,
    ownerId: null,
    createdAt: AT,
    lastMessageAt: null,
    ...overrides,
  };
}

function message(overrides: Partial<Message> = {}): Message {
  return {
    id: '00000000-0000-7000-8000-000000000030',
    projectId: '00000000-0000-7000-8000-0000000000aa',
    channelId: '00000000-0000-7000-8000-000000000020',
    authorId: ADA,
    body: 'Cut is up, @grace',
    mentions: [GRACE],
    assetIds: [],
    via: 'web',
    createdAt: AT,
    editedAt: null,
    deletedAt: null,
    deletedBy: null,
    version: 1,
    ...overrides,
  };
}

/** The error it threw, or a failure if it did not throw. */
function thrown(work: () => unknown): DomainError {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    return error as DomainError;
  }
  throw new Error('expected it to throw');
}

describe('channel visibility', () => {
  it("shows the project's channel and task threads to every member", () => {
    for (const kind of ['project', 'task'] as const) {
      expect(canSeeChannel(channel({ kind }), ADA)).toBe(true);
      expect(canSeeChannel(channel({ kind }), GRACE)).toBe(true);
    }
  });

  it('shows a lane to its member alone', () => {
    const lane = channel({ kind: 'lane', ownerId: GRACE });
    expect(canSeeChannel(lane, GRACE)).toBe(true);
    expect(canSeeChannel(lane, ADA)).toBe(false);
  });

  it("sends a lane's events to its member, and every other channel's to the members", () => {
    expect(channelAudience(channel({ kind: 'lane', ownerId: GRACE }))).toEqual({
      kind: 'users',
      userIds: [GRACE],
    });
    expect(channelAudience(channel())).toEqual({ kind: 'members' });
    expect(channelAudience(channel({ kind: 'task' }))).toEqual({ kind: 'members' });
  });
});

describe('parseMessageBody', () => {
  it('keeps Markdown and line breaks, trimmed and without invisible characters', () => {
    expect(parseMessageBody('  **Cut 2** is up\r\n\n- intro​\n- outro  ')).toBe(
      '**Cut 2** is up\n\n- intro\n- outro',
    );
  });

  it('refuses a message with nothing to read', () => {
    for (const body of ['', '   ', '\n\t\n', '​﻿']) {
      const error = thrown(() => parseMessageBody(body));
      expect(error).toBeInstanceOf(Validation);
      expect(error.code).toBe('message_invalid');
      expect((error as Validation).fieldErrors).toMatchObject([
        { path: 'body', code: 'body_empty' },
      ]);
    }
  });

  it('lets a message that carries files or links say nothing', () => {
    expect(parseMessageBody('  ', 1)).toBe('');
    expect(parseMessageBody(' Cut 2 ', 2)).toBe('Cut 2');
  });

  it(`counts characters, not code units, up to ${MAX_MESSAGE_LENGTH}`, () => {
    const emoji = '🎬'.repeat(MAX_MESSAGE_LENGTH);
    expect(parseMessageBody(emoji)).toBe(emoji);
    const error = thrown(() => parseMessageBody('a'.repeat(MAX_MESSAGE_LENGTH + 1)));
    expect((error as Validation).fieldErrors).toMatchObject([
      { path: 'body', code: 'body_too_long' },
    ]);
  });
});

describe('messageAssetIds', () => {
  const ids = Array.from(
    { length: MAX_MESSAGE_ATTACHMENTS + 1 },
    (_, index) => `00000000-0000-7000-8000-${String(index).padStart(12, '0')}`,
  );

  it('keeps each asset once, in the order given', () => {
    expect(messageAssetIds([ids[1]!, ids[0]!, ids[1]!])).toEqual([ids[1], ids[0]]);
    expect(messageAssetIds([])).toEqual([]);
  });

  it(`refuses more than ${MAX_MESSAGE_ATTACHMENTS}`, () => {
    expect(messageAssetIds(ids.slice(0, MAX_MESSAGE_ATTACHMENTS))).toHaveLength(
      MAX_MESSAGE_ATTACHMENTS,
    );
    const error = thrown(() => messageAssetIds(ids));
    expect(error.code).toBe('message_invalid');
    expect((error as Validation).fieldErrors).toMatchObject([
      { path: 'assetIds', code: 'too_many_attachments' },
    ]);
  });
});

describe('mentionedHandles', () => {
  it('finds handles in the order they first appear, lowercased, each once', () => {
    expect(mentionedHandles('@Linus and @grace: over to you, @LINUS')).toEqual(['linus', 'grace']);
  });

  it('reads a handle up to the punctuation around it', () => {
    expect(mentionedHandles('(@grace), @ada.lovelace! thanks @linus.')).toEqual([
      'grace',
      'ada.lovelace',
      'linus',
    ]);
    expect(mentionedHandles("@grace's cut... and @ada.lovelace...")).toEqual([
      'grace',
      'ada.lovelace',
    ]);
  });

  it('ignores email addresses and an @ inside a word', () => {
    expect(mentionedHandles('mail grace@example.com or ada.lovelace@example.com')).toEqual([]);
    expect(mentionedHandles('rate@grace @@linus')).toEqual([]);
  });

  it('ignores code', () => {
    expect(mentionedHandles('run `npm i @grace/cli` then\n```\n@linus\n```\n@ada')).toEqual([
      'ada',
    ]);
  });

  it('ignores what no handle could be, without mentioning a part of it', () => {
    // Too short, a bad start, two dots, reserved, and letters a handle cannot have.
    expect(mentionedHandles('@ab @_grace @a..b @admin @troupe_bot @gracé @über')).toEqual([]);
  });

  it(`stops at ${MAX_MENTIONS} handles`, () => {
    const handles = Array.from({ length: MAX_MENTIONS + 5 }, (_, index) => `member${index}`);
    expect(mentionedHandles(handles.map((handle) => `@${handle}`).join(' '))).toEqual(
      handles.slice(0, MAX_MENTIONS),
    );
  });
});

describe('message changes', () => {
  it('belongs to its author, and a system message to nobody', () => {
    expect(messageOwnership(message())).toEqual({ createdBy: ADA });
    expect(messageOwnership(message({ authorId: null, via: 'system' }))).toEqual({
      createdBy: 'system',
    });
  });

  it('records an edit with its new mentions as a new version', () => {
    expect(editedMessage(message(), 'Cut is up, @ada', [ADA], LATER)).toEqual(
      message({ body: 'Cut is up, @ada', mentions: [ADA], editedAt: LATER, version: 2 }),
    );
  });

  it('clears a deleted message but keeps who deleted it and when', () => {
    expect(deletedMessage(message(), GRACE, LATER)).toEqual(
      message({
        body: '',
        mentions: [],
        assetIds: [],
        deletedAt: LATER,
        deletedBy: GRACE,
        version: 2,
      }),
    );
  });

  it('keeps the files and links of an edited message', () => {
    const asset = '00000000-0000-7000-8000-000000000040';
    expect(editedMessage(message({ assetIds: [asset] }), 'Now with words', [], LATER)).toEqual(
      message({
        body: 'Now with words',
        mentions: [],
        assetIds: [asset],
        editedAt: LATER,
        version: 2,
      }),
    );
  });

  it('refuses to edit a deleted message', () => {
    const deleted = deletedMessage(message(), ADA, AT);
    for (const work of [
      () => assertNotDeleted(deleted),
      () => editedMessage(deleted, 'Back again', [], LATER),
    ]) {
      const error = thrown(work);
      expect(error).toBeInstanceOf(InvalidState);
      expect(error.code).toBe('message_deleted');
    }
    expect(() => assertNotDeleted(message())).not.toThrow();
  });
});
