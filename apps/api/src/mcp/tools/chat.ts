import { z } from 'zod';
import { type Channel, MAX_MESSAGE_LENGTH } from '../../domain/chat.js';
import type { Actor } from '../../domain/users.js';
import type { ChatService } from '../../services/chat.js';
import { defineTool, type AgentTool, type McpServices } from '../registry.js';
import { pageInput } from './paging.js';
import { messageSummary } from './tasks.js';

/** The channels the chat tools reach. A task's thread is the task tools'. */
const CHAT_CHANNELS = ['project', 'lane'] as const;
type ChatChannel = (typeof CHAT_CHANNELS)[number];

const where = {
  projectId: z.uuid().describe('The project, by its id from list_projects.'),
  channel: z
    .enum(CHAT_CHANNELS)
    .describe(
      "`project`: the project's group chat, which every member reads. `lane`: the person's " +
        'private channel, which only they and their own Claude Code see.',
    ),
};

/** The project's channel, or the actor's own lane: opened if nobody had yet. */
async function channelOf(
  chat: ChatService,
  actor: Actor,
  projectId: string,
  kind: ChatChannel,
): Promise<Channel> {
  const listed = await chat.channels(actor, projectId);
  const found = listed.find(({ channel }) => channel.kind === kind);
  if (found === undefined) throw new Error(`The project's ${kind} channel was not listed.`);
  return found.channel;
}

/** The project's chat and the person's lane, for their own Claude Code (#29). */
export function chatTools({ chat }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'read_chat',
      title: 'Read the chat',
      description:
        "Reads the project's group chat, or the person's private lane, newest message first: " +
        'what the team said and decided. Work agreed there can be proposed with propose_tasks, ' +
        "naming the messages by id. A task's own thread comes with get_task_brief. When " +
        '`nextCursor` is not null, pass it as `cursor` for older messages.',
      input: z.object({ ...where, ...pageInput }).strict(),
      readOnly: true,
      async run({ actor }, { projectId, channel: kind, ...page }) {
        const channel = await channelOf(chat, actor, projectId, kind);
        const messages = await chat.messages(actor, projectId, channel.id, page);
        return {
          channelId: channel.id,
          channel: kind,
          messages: messages.items.map(messageSummary),
          nextCursor: messages.nextCursor,
        };
      },
    }),
    defineTool({
      name: 'post_to_chat',
      title: 'Post in the chat',
      description:
        "Posts a message as the person, through Claude Code: in the project's group chat for " +
        'the whole team, or in their private lane for them alone. Mention someone with @ and ' +
        'their handle. News about one task goes in its thread instead, with post_update.',
      input: z
        .object({
          ...where,
          body: z
            .string()
            .min(1)
            .describe(`Markdown, at most ${String(MAX_MESSAGE_LENGTH)} characters.`),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, { projectId, channel: kind, body }) {
        const channel = await channelOf(chat, actor, projectId, kind);
        return { message: messageSummary(await chat.post(actor, projectId, channel.id, { body })) };
      },
    }),
  ];
}
