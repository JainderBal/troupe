import type { Asset } from '../domain/assets.js';
import {
  assertNotDeleted,
  type Channel,
  canSeeChannel,
  channelAudience,
  deletedMessage,
  editedMessage,
  type Message,
  mentionedHandles,
  messageAssetIds,
  messageOwnership,
  parseMessageBody,
} from '../domain/chat.js';
import { Validation } from '../domain/errors.js';
import { type EventActor, type EventPayload, systemActor } from '../domain/events.js';
import { isUuid } from '../domain/ids.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import type { Actor, User } from '../domain/users.js';
import { assertVersion, FIRST_VERSION } from '../domain/versioning.js';
import { inWorkspace } from '../domain/policies.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { Logger } from '../ports/logger.js';
import type { AssetRepository } from '../repositories/assets.js';
import { type ChatRepository, channelNotFound, messageNotFound } from '../repositories/chat.js';
import type { MembershipRepository, ProjectRepository } from '../repositories/projects.js';
import { type TaskRepository, taskNotFound } from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import { assertAllowed, type Authz } from './authz.js';
import type { EventRecorder } from './events.js';

export interface ChatServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly chat: ChatRepository;
  readonly tasks: TaskRepository;
  readonly assets: AssetRepository;
  readonly memberships: MembershipRepository;
  /** Locks each project whose messages a person deletes all at once (#58). */
  readonly projects: ProjectRepository;
  readonly users: UserRepository;
  readonly authz: Authz;
  readonly events: EventRecorder;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** How many task threads the channel list shows: the most recently active ones. */
export const MAX_LISTED_THREADS = 100;

/** A channel, with what to call it. */
export interface ChannelView {
  readonly channel: Channel;
  /** The task's title, for a task's thread; null for the other channels. */
  readonly taskTitle: string | null;
}

export interface ChannelsInput {
  /** That task's thread alone, opened if nobody had yet. */
  readonly taskId?: string | null;
}

/** A message, with its author to name them by and the files and links it carries. */
export interface MessageView {
  readonly message: Message;
  /** Null for a message Troupe posted, and for an account that no longer exists. */
  readonly author: User | null;
  /** In the order they were attached; any deleted since are left out. */
  readonly attachments: readonly Asset[];
}

export interface MessagesInput {
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface MessageInput {
  /** Markdown. Empty is fine for a message that carries files or links. */
  readonly body: string;
}

export interface NewMessageInput extends MessageInput {
  /** Ready files and links of the project to attach, at most `MAX_MESSAGE_ATTACHMENTS`. */
  readonly assetIds?: readonly string[];
}

/**
 * A channel of the project that the actor sees. Someone else's lane is as missing as a channel
 * that does not exist, so its existence never shows.
 *
 * @throws NotFound `channel_not_found`
 */
export async function visibleChannel(
  chat: ChatRepository,
  actor: Actor,
  projectId: string,
  channelId: string,
): Promise<Channel> {
  const channel = isUuid(channelId) ? await chat.getChannel(projectId, channelId) : null;
  if (channel === null || !canSeeChannel(channel, actor.userId)) throw channelNotFound();
  return channel;
}

/**
 * A message in the channel, deleted or not.
 *
 * @throws NotFound `message_not_found`
 */
export async function channelMessage(
  chat: ChatRepository,
  channel: Channel,
  messageId: string,
): Promise<Message> {
  const message = isUuid(messageId) ? await chat.getMessage(channel.id, messageId) : null;
  if (message === null) throw messageNotFound();
  return message;
}

/** What message events say: where the message is and whom it names, never its words. */
function messagePayload(
  channel: Channel,
  message: Message,
  extra: EventPayload = {},
): EventPayload {
  return {
    channelId: channel.id,
    kind: channel.kind,
    taskId: channel.taskId,
    messageId: message.id,
    authorId: message.authorId,
    mentions: [...message.mentions],
    assetIds: [...message.assetIds],
    ...extra,
  };
}

/**
 * Chat (#21): the project's channel, a thread for each task, and each member's private lane. A
 * member sees the project's channel and every thread, and their own lane only: anyone else, owners
 * included, gets the 404 of a channel that does not exist. Each channel's events go to the people
 * who see it, so a lane's never reach anyone but its member.
 *
 * Changes run under the project's row lock, like every change to a project, so a message never
 * lands in a project its author just left, or in a task's thread as the task goes.
 */
export class ChatService {
  readonly #deps: ChatServiceDeps;

  constructor(deps: ChatServiceDeps) {
    this.#deps = deps;
  }

  /**
   * The channels the actor sees: the project's channel, their own lane, then the task threads
   * people have talked in, the most recently active first (at most `MAX_LISTED_THREADS`). With a
   * task, that task's thread alone. A channel is opened the first time it is listed.
   *
   * @throws NotFound `task_not_found`
   */
  async channels(
    actor: Actor,
    projectId: string,
    input: ChannelsInput = {},
  ): Promise<ChannelView[]> {
    const { unitOfWork, authz, chat, tasks } = this.#deps;
    return unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'workspace.read');
      const taskId = input.taskId ?? null;
      if (taskId !== null) {
        const task = isUuid(taskId) ? await tasks.get(projectId, taskId) : null;
        if (task === null) throw taskNotFound();
        const thread = await this.#ensure(projectId, 'task', { taskId: task.id });
        return [{ channel: thread, taskTitle: task.title }];
      }
      const general = await this.#ensure(projectId, 'project');
      const lane = await this.#ensure(projectId, 'lane', { ownerId: actor.userId });
      const threads = await chat.listTaskThreads(projectId, MAX_LISTED_THREADS);
      return [
        { channel: general, taskTitle: null },
        { channel: lane, taskTitle: null },
        ...threads,
      ];
    });
  }

  /**
   * A page of a channel's messages, newest first. Deleted ones keep their place, without their
   * words. Agents may read too.
   *
   * @throws NotFound `channel_not_found`
   * @throws Validation `invalid_cursor`
   */
  async messages(
    actor: Actor,
    projectId: string,
    channelId: string,
    input: MessagesInput = {},
  ): Promise<Page<MessageView>> {
    const { authz, chat } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const channel = await this.#channel(actor, projectId, channelId);
    const page = pageRequest(input);
    const rows = await chat.listMessages(channel.id, {
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    return toPage(await this.#views(projectId, rows), page.limit, ({ message }) =>
      timeCursor(message),
    );
  }

  /**
   * One message of a channel the actor sees, such as one that mentioned them. A deleted one comes
   * back deleted, without its words.
   *
   * @throws NotFound `channel_not_found`, `message_not_found`
   */
  async message(
    actor: Actor,
    projectId: string,
    channelId: string,
    messageId: string,
  ): Promise<MessageView> {
    const { authz, chat } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const channel = await this.#channel(actor, projectId, channelId);
    const message = await chat.getMessage(channel.id, messageId);
    if (message === null) throw messageNotFound();
    return this.#view(message);
  }

  /**
   * Posts a message in a channel the actor sees. It mentions the members it names by handle who
   * see the channel too; other handles stay plain text. It may carry ready files and links of the
   * project, with or without words.
   *
   * @throws NotFound `channel_not_found`
   * @throws Validation `message_invalid`
   * @throws InvalidState `project_done`
   */
  async post(
    actor: Actor,
    projectId: string,
    channelId: string,
    input: NewMessageInput,
  ): Promise<MessageView> {
    const assetIds = messageAssetIds(input.assetIds ?? []);
    const body = parseMessageBody(input.body, assetIds.length);
    const { unitOfWork, authz, chat, events, ids, clock, logger } = this.#deps;
    const message = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const channel = await this.#channel(actor, projectId, channelId);
      assertAllowed(actor, access, 'message.post');
      await this.#assertAttachable(projectId, assetIds);
      const posted: Message = {
        id: ids.next(),
        projectId,
        channelId: channel.id,
        authorId: actor.userId,
        body,
        mentions: await this.#mentions(projectId, channel, body),
        assetIds,
        via: actor.via,
        createdAt: clock.now(),
        editedAt: null,
        deletedAt: null,
        deletedBy: null,
        version: FIRST_VERSION,
      };
      await chat.insertMessage(posted);
      await events.record({
        type: 'message.posted',
        projectId,
        actor,
        audience: channelAudience(channel),
        payload: messagePayload(channel, posted),
      });
      return posted;
    });
    logger.info(
      { projectId, channelId: message.channelId, messageId: message.id },
      'message posted',
    );
    return this.#view(message);
  }

  /**
   * Posts a notice from Troupe in the project's channel, saying what someone's action did there,
   * such as a proposed task accepted onto the board (#29), or a brief (#31). It names nobody, and
   * nobody wrote it: its event says on whose behalf Troupe posted it. Joins that action's unit.
   */
  async announce(
    cause: Pick<Actor, 'userId'>,
    projectId: string,
    body: string,
  ): Promise<MessageView> {
    const { unitOfWork, chat, events, ids, clock } = this.#deps;
    const message = await unitOfWork.run(async () => {
      const channel = await this.#ensure(projectId, 'project');
      const notice: Message = {
        id: ids.next(),
        projectId,
        channelId: channel.id,
        authorId: null,
        body: parseMessageBody(body),
        mentions: [],
        assetIds: [],
        via: 'system',
        createdAt: clock.now(),
        editedAt: null,
        deletedAt: null,
        deletedBy: null,
        version: FIRST_VERSION,
      };
      await chat.insertMessage(notice);
      await events.record({
        type: 'message.posted',
        projectId,
        actor: systemActor(cause.userId),
        audience: channelAudience(channel),
        payload: messagePayload(channel, notice),
      });
      return notice;
    });
    return this.#view(message);
  }

  /**
   * Rewrites one of the actor's own messages, against the version they last loaded. Its mentions
   * follow the new words; the event names the members it mentions for the first time. The same
   * words change nothing. What it carries stays as posted, so a message with files or links may
   * lose its words.
   *
   * @throws NotFound `channel_not_found` or `message_not_found`
   * @throws Forbidden `not_allowed` for someone else's message
   * @throws Validation `message_invalid`
   * @throws InvalidState `message_deleted` or `project_done`
   * @throws PreconditionFailed `stale_version`
   */
  async edit(
    actor: Actor,
    projectId: string,
    channelId: string,
    messageId: string,
    expectedVersion: number,
    input: MessageInput,
  ): Promise<MessageView> {
    // Words alone are checked here; whether none will do depends on what the message carries.
    const body = parseMessageBody(input.body, 1);
    const { unitOfWork, authz, chat, events, clock, logger } = this.#deps;
    const result = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const channel = await this.#channel(actor, projectId, channelId);
      const message = await this.#message(channel, messageId);
      assertAllowed(actor, access, 'message.edit', messageOwnership(message));
      assertNotDeleted(message);
      assertVersion(message.version, expectedVersion, 'message');
      parseMessageBody(body, message.assetIds.length);
      if (message.body === body) return { message, edited: false };

      const mentions = await this.#mentions(projectId, channel, body);
      const edited = editedMessage(message, body, mentions, clock.now());
      await chat.updateMessage(edited);
      await events.record({
        type: 'message.edited',
        projectId,
        actor,
        audience: channelAudience(channel),
        payload: messagePayload(channel, edited, {
          newMentions: mentions.filter((userId) => !message.mentions.includes(userId)),
        }),
      });
      return { message: edited, edited: true };
    });
    if (result.edited) logger.info({ projectId, channelId, messageId }, 'message edited');
    return this.#view(result.message);
  }

  /**
   * Deletes a message: its author may, and owners may in the project's channel and the task
   * threads. Its words and mentions go; its place, its author and who deleted it stay. A message
   * deleted already stays as it is.
   *
   * @throws NotFound `channel_not_found` or `message_not_found`
   * @throws Forbidden `not_allowed` for a member and someone else's message
   * @throws InvalidState `project_done`
   */
  async delete(
    actor: Actor,
    projectId: string,
    channelId: string,
    messageId: string,
  ): Promise<void> {
    const { unitOfWork, authz, chat, events, clock, logger } = this.#deps;
    const deleted = await unitOfWork.run(async () => {
      const access = await authz.access(actor, projectId, { forUpdate: true });
      const channel = await this.#channel(actor, projectId, channelId);
      const message = await this.#message(channel, messageId);
      assertAllowed(actor, access, 'message.delete', messageOwnership(message));
      if (message.deletedAt !== null) return false;

      const gone = deletedMessage(message, actor.userId, clock.now());
      await chat.updateMessage(gone);
      await events.record({
        type: 'message.deleted',
        projectId,
        actor,
        audience: channelAudience(channel),
        payload: messagePayload(channel, gone),
      });
      return true;
    });
    if (deleted) logger.info({ projectId, channelId, messageId }, 'message deleted');
  }

  /**
   * Deletes every message the person wrote, in every project, each as if they deleted it (#58):
   * when they delete their account and ask for their messages to go too. In the caller's unit,
   * locking each project in id order, as every unit that locks several does. Returns how many.
   */
  async deleteAllOf(actor: EventActor): Promise<number> {
    const { chat, projects, events, clock } = this.#deps;
    const written = await chat.messagesBy(actor.userId);
    const at = clock.now();
    let deleted = 0;
    for (const projectId of [...new Set(written.map((message) => message.projectId))].sort()) {
      await projects.getForUpdate(projectId);
      for (const { channelId, id } of written.filter((one) => one.projectId === projectId)) {
        const channel = await chat.getChannel(projectId, channelId);
        // Read again under the project's lock: an edit or a delete may have come first.
        const message = channel === null ? null : await chat.getMessage(channelId, id);
        if (channel === null || message === null || message.deletedAt !== null) continue;
        const gone = deletedMessage(message, actor.userId, at);
        await chat.updateMessage(gone);
        await events.record({
          type: 'message.deleted',
          projectId,
          actor,
          audience: channelAudience(channel),
          payload: messagePayload(channel, gone),
        });
        deleted += 1;
      }
    }
    return deleted;
  }

  /** The project's channel, the member's lane or the task's thread, opened if it was not yet. */
  #ensure(
    projectId: string,
    kind: Channel['kind'],
    of: { readonly taskId?: string; readonly ownerId?: string } = {},
  ): Promise<Channel> {
    const { chat, ids, clock } = this.#deps;
    return chat.ensureChannel({
      id: ids.next(),
      projectId,
      kind,
      taskId: of.taskId ?? null,
      ownerId: of.ownerId ?? null,
      createdAt: clock.now(),
      lastMessageAt: null,
    });
  }

  /** @throws NotFound `channel_not_found`, for someone else's lane too */
  #channel(actor: Actor, projectId: string, channelId: string): Promise<Channel> {
    return visibleChannel(this.#deps.chat, actor, projectId, channelId);
  }

  /** @throws NotFound `message_not_found` */
  #message(channel: Channel, messageId: string): Promise<Message> {
    return channelMessage(this.#deps.chat, channel, messageId);
  }

  /**
   * The members a body mentions who see the channel, in the order their handles first appear.
   * Someone still joining (#94) reads no chat yet, so nobody mentions them.
   */
  async #mentions(projectId: string, channel: Channel, body: string): Promise<string[]> {
    const handles = mentionedHandles(body);
    if (handles.length === 0) return [];
    const members = await this.#deps.memberships.list(projectId);
    const byHandle = new Map(
      members.flatMap(({ membership, user }) =>
        user.handle === null || !inWorkspace(membership.role)
          ? []
          : [[user.handle, user.id] as const],
      ),
    );
    return handles.flatMap((handle) => {
      const userId = byHandle.get(handle);
      return userId !== undefined && canSeeChannel(channel, userId) ? [userId] : [];
    });
  }

  /**
   * @throws Validation `message_invalid` (`asset_not_found`) unless every id is of a ready file or
   *   link of the project
   */
  async #assertAttachable(projectId: string, assetIds: readonly string[]): Promise<void> {
    if (assetIds.length === 0) return;
    const ready = assetIds.every(isUuid)
      ? await this.#deps.assets.getReady(projectId, assetIds)
      : [];
    if (ready.length === assetIds.length) return;
    const found = new Set(ready.map(({ id }) => id));
    const missing = assetIds.filter((id) => !found.has(id));
    throw new Validation('message_invalid', 'Some files or links cannot be attached.', [
      {
        path: 'assetIds',
        code: 'asset_not_found',
        message: `Not an uploaded file or a link of this project: ${missing.join(', ')}.`,
      },
    ]);
  }

  async #views(projectId: string, messages: readonly Message[]): Promise<MessageView[]> {
    const { users, assets } = this.#deps;
    const authorIds = [
      ...new Set(messages.flatMap(({ authorId }) => (authorId === null ? [] : [authorId]))),
    ];
    const assetIds = [...new Set(messages.flatMap((message) => message.assetIds))];
    const [authors, attached] = await Promise.all([
      authorIds.length === 0 ? [] : users.getMany(authorIds),
      assetIds.length === 0 ? [] : assets.getReady(projectId, assetIds),
    ]);
    const byId = new Map(authors.map((user) => [user.id, user]));
    const assetsById = new Map(attached.map((asset) => [asset.id, asset]));
    return messages.map((message) => ({
      message,
      author: message.authorId === null ? null : (byId.get(message.authorId) ?? null),
      attachments: message.assetIds.flatMap((id) => {
        const asset = assetsById.get(id);
        return asset === undefined ? [] : [asset];
      }),
    }));
  }

  async #view(message: Message): Promise<MessageView> {
    const [view] = await this.#views(message.projectId, [message]);
    return view!;
  }
}
