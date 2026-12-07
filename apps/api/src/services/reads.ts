import { type ReadMarker, summarizeUnread, type UnreadSummary } from '../domain/reads.js';
import { type Actor, reaches } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { ChatRepository } from '../repositories/chat.js';
import type { ReadRepository } from '../repositories/reads.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { Authz } from './authz.js';
import { channelMessage, visibleChannel } from './chat.js';

export interface ReadServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly reads: ReadRepository;
  readonly chat: ChatRepository;
  readonly authz: Authz;
  readonly clock: Clock;
}

export interface MarkReadInput {
  /** Read up to this message of the channel; up to its latest when left out. */
  readonly messageId?: string | null;
}

/** How far the member has read a channel. */
export interface ReadState {
  readonly channelId: string;
  /** Null while they have read nothing there, as in a channel nobody has written in yet. */
  readonly marker: ReadMarker | null;
}

/**
 * Read state (#22): how far each member has read each channel they see, and what is unread for
 * them. Only the person marks their own reading: their Claude Code reads chat without marking it,
 * since they have not read it themselves. Reading changes nothing anyone else sees, so it records
 * no events and takes no project lock; a done project's chat can still be read.
 */
export class ReadService {
  readonly #deps: ReadServiceDeps;

  constructor(deps: ReadServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Marks the channel read up to the message, or its latest, unless the actor read further
   * already: a marker never moves back, so an old tab does not unread what another read since.
   *
   * @throws NotFound `channel_not_found` or `message_not_found`
   * @throws Forbidden `agent_not_allowed`
   */
  async markRead(
    actor: Actor,
    projectId: string,
    channelId: string,
    input: MarkReadInput = {},
  ): Promise<ReadState> {
    const { unitOfWork, authz, chat, reads, clock } = this.#deps;
    return unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'chat.mark_read');
      const channel = await visibleChannel(chat, actor, projectId, channelId);
      const messageId = input.messageId ?? null;
      const message =
        messageId === null
          ? ((await chat.listMessages(channel.id, { before: null, limit: 1 }))[0] ?? null)
          : await channelMessage(chat, channel, messageId);
      if (message === null) {
        return { channelId: channel.id, marker: await reads.get(actor.userId, channel.id) };
      }
      const marker = await reads.advance({
        userId: actor.userId,
        projectId,
        channelId: channel.id,
        lastReadMessageId: message.id,
        lastReadMessageAt: message.createdAt,
        updatedAt: clock.now(),
      });
      return { channelId: channel.id, marker };
    });
  }

  /**
   * Marks every channel of the project the actor sees read up to its latest message: the
   * project's channel, the task threads and their own lane. Returns how many markers moved.
   *
   * @throws Forbidden `agent_not_allowed`
   */
  async markAllRead(actor: Actor, projectId: string): Promise<number> {
    const { unitOfWork, authz, reads, clock } = this.#deps;
    return unitOfWork.run(async () => {
      await authz.require(actor, projectId, 'chat.mark_read');
      return reads.advanceAll(projectId, actor.userId, clock.now());
    });
  }

  /**
   * What is unread for the actor across the projects they are in now, by project and channel,
   * with how many of those messages mention them. Their Claude Code may ask too.
   */
  async unread(actor: Actor): Promise<UnreadSummary> {
    const counts = await this.#deps.reads.unreadCounts(actor.userId);
    // An agent token limited to a project (#26) hears of that project only.
    return summarizeUnread(counts.filter(({ projectId }) => reaches(actor, projectId)));
  }
}
