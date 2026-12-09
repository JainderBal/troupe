import { z } from 'zod';
import type { Asset } from '../../domain/assets.js';
import { MAX_MESSAGE_LENGTH } from '../../domain/chat.js';
import {
  MAX_BLOCKED_REASON_LENGTH,
  TASK_STATUSES,
  taskRef,
  type Task,
} from '../../domain/tasks.js';
import type { Deliverable } from '../../domain/terms.js';
import type { Actor, User } from '../../domain/users.js';
import { MAX_FINISH_LINKS, type TaskBrief } from '../../services/agent-work.js';
import type { MessageView } from '../../services/chat.js';
import { defineTool, type AgentTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';
import { pageInput } from './paging.js';

/** A task as tools show it: its reference, where it stands, and what people wrote, marked. */
export function taskSummary(task: Task, actor: Actor) {
  return {
    ref: taskRef(task),
    id: task.id,
    projectId: task.projectId,
    title: untrusted(task.title),
    kind: task.kind,
    status: task.status,
    blockedReason: untrusted(task.blockedReason),
    priority: task.priority,
    labels: task.labels.map((label) => untrusted(label)),
    assigneeId: task.assigneeId,
    assignedToYou: task.assigneeId === actor.userId,
    dueDate: task.dueDate,
    deliverableKey: task.deliverableKey,
    requiresReview: task.requiresReview,
    updatedAt: task.updatedAt.toISOString(),
  };
}

/** A file or link as tools show it. A file's bytes stay in Troupe; a link's address is given. */
export function assetSummary(asset: Asset) {
  return {
    id: asset.id,
    kind: asset.kind,
    title: untrusted(asset.title),
    url: untrusted(asset.url),
  };
}

/** A person as tools show them: their id, their handle to mention them by, and their name. */
export function personSummary(user: User) {
  return { id: user.id, handle: user.handle, displayName: untrusted(user.displayName) };
}

/** A chat message as tools show it: who wrote it and how, and its words, marked. */
export function messageSummary({ message, author, attachments }: MessageView) {
  const deleted = message.deletedAt !== null;
  return {
    id: message.id,
    channelId: message.channelId,
    author: author === null ? null : personSummary(author),
    via: message.via,
    body: deleted ? null : untrusted(message.body),
    deleted,
    attachments: attachments.map(assetSummary),
    createdAt: message.createdAt.toISOString(),
    editedAt: message.editedAt?.toISOString() ?? null,
  };
}

/** An agreed deliverable as tools show it: who delivers what, how many, and by when. */
export function deliverableSummary(deliverable: Deliverable) {
  return {
    key: deliverable.key,
    deliveredBy: deliverable.userId,
    description: untrusted(deliverable.description),
    quantity: deliverable.quantity,
    dueDate: deliverable.dueDate,
  };
}

function briefOutput(brief: TaskBrief, actor: Actor) {
  const { task, project, deliverable, ops, thread } = brief;
  const details = ops?.details ?? null;
  const vendor = details?.vendor ?? null;
  return {
    task: { ...taskSummary(task, actor), description: untrusted(task.description) },
    project: {
      id: project.id,
      title: untrusted(project.title),
      story: untrusted(project.story),
      status: project.status,
      timezone: project.timezone,
    },
    deliverable: deliverable === null ? null : deliverableSummary(deliverable),
    ops:
      ops === null
        ? null
        : {
            category: details?.category ?? null,
            vendor:
              vendor === null
                ? null
                : {
                    name: untrusted(vendor.name),
                    email: untrusted(vendor.email),
                    phone: untrusted(vendor.phone),
                    url: untrusted(vendor.url),
                  },
            budgetNote: untrusted(details?.budgetNote ?? null),
            checklist: ops.checklist.map((item) => ({
              id: item.id,
              text: untrusted(item.text),
              done: item.done,
              assigneeId: item.assigneeId,
            })),
          },
    thread: { channelId: thread.channelId, messages: thread.messages.map(messageSummary) },
  };
}

/** How every task tool names its task. */
export const taskPointer = {
  taskRef: z
    .string()
    .min(1)
    .max(32)
    .describe('The task, by its reference: T- and its number, as in T-12.'),
  projectId: z
    .uuid()
    .optional()
    .describe(
      "The task's project. Needed only when the person has a task with this number in more " +
        'than one project: the error then lists them.',
    ),
};

/** The work loop on a task, for the person's own Claude Code (#28). */
export function taskTools({ tasks, agentWork }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'list_my_tasks',
      title: 'List my tasks',
      description:
        'Lists the tasks assigned to the person, across their projects or in one, soonest due ' +
        'first and undated last. Open tasks (not done) unless a status is asked for. Each has a ' +
        'reference such as T-12, which the other task tools take. When `nextCursor` is not null, ' +
        'pass it as `cursor` for the next page.',
      input: z
        .object({
          projectId: z.uuid().optional().describe("Only this project's tasks."),
          status: z.enum(TASK_STATUSES).optional().describe('Only tasks in this column.'),
          ...pageInput,
        })
        .strict(),
      readOnly: true,
      async run({ actor }, input) {
        const page = await tasks.listMine(actor, input);
        return {
          items: page.items.map(({ task, projectTitle }) => ({
            ...taskSummary(task, actor),
            project: { id: task.projectId, title: untrusted(projectTitle) },
          })),
          nextCursor: page.nextCursor,
        };
      },
    }),
    defineTool({
      name: 'get_task_brief',
      title: 'Read a task brief',
      description:
        'Everything to start work on a task: the task and its description, the project and its ' +
        'story, the agreed deliverable it works towards, an ops task’s details and checklist, ' +
        'and the latest messages in its thread, oldest first. Read it before starting, and ' +
        'again to catch up; read_notes has what people left on it.',
      input: z.object(taskPointer).strict(),
      readOnly: true,
      async run({ actor }, input) {
        return briefOutput(await agentWork.brief(actor, input), actor);
      },
      projectOf: (output) => output.task.projectId,
      taskOf: (output) => output.task.id,
    }),
    defineTool({
      name: 'start_work',
      title: 'Start work on a task',
      description:
        'Moves the task to the top of In progress, as the person, so the team sees the work has ' +
        'started. A task in progress already stays as it is; a done one is not reopened.',
      input: z.object(taskPointer).strict(),
      readOnly: false,
      async run({ actor }, input) {
        return { task: taskSummary(await agentWork.start(actor, input), actor) };
      },
      projectOf: (output) => output.task.projectId,
      taskOf: (output) => output.task.id,
      session: 'start',
    }),
    defineTool({
      name: 'post_update',
      title: 'Post an update on a task',
      description:
        "Posts a message in the task's thread, as the person through Claude Code: progress, a " +
        'question for the team, what is in the way. Mention someone with @ and their handle.',
      input: z
        .object({
          ...taskPointer,
          body: z
            .string()
            .min(1)
            .describe(`Markdown, at most ${String(MAX_MESSAGE_LENGTH)} characters.`),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, { body, ...task }) {
        const posted = await agentWork.postUpdate(actor, task, body);
        return { task: taskSummary(posted.task, actor), message: messageSummary(posted.message) };
      },
      projectOf: (output) => output.task.projectId,
      taskOf: (output) => output.task.id,
    }),
    defineTool({
      name: 'set_task_status',
      title: 'Move a task',
      description:
        'Moves the task to the top of a column: todo, in_progress, blocked (say what it is ' +
        'waiting for in blockedReason) or done. A task that needs review is done only once its ' +
        'submitted work passes review, and a task goes into review only when its work is ' +
        'submitted, so neither move is made here. Where the task is already, it stays.',
      input: z
        .object({
          ...taskPointer,
          status: z.enum(TASK_STATUSES).describe('The column it goes to.'),
          blockedReason: z
            .string()
            .min(1)
            .optional()
            .describe(
              `What it is waiting for, at most ${String(MAX_BLOCKED_REASON_LENGTH)} characters. ` +
                'Needed for blocked; ignored otherwise.',
            ),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, { status, blockedReason, ...task }) {
        const moved = await agentWork.setStatus(actor, task, status, blockedReason ?? null);
        return { task: taskSummary(moved, actor) };
      },
      projectOf: (output) => output.task.projectId,
      taskOf: (output) => output.task.id,
    }),
    defineTool({
      name: 'finish_work',
      title: 'Finish work on a task',
      description:
        'Finishes a task in one step: keeps the links to the finished work on the task (a ' +
        "folder, an upload, a draft post), posts the summary in the task's thread carrying " +
        'them, and moves the task to done. A task that needs review stays where it is, with ' +
        '`needsReview: true`: the person submits its work for review in Troupe. If any part is ' +
        'refused, nothing is kept.',
      input: z
        .object({
          ...taskPointer,
          summary: z
            .string()
            .min(1)
            .describe(
              `What was done, in Markdown, at most ${String(MAX_MESSAGE_LENGTH)} characters.`,
            ),
          links: z
            .array(
              z
                .object({
                  url: z.string().min(1).describe('An http or https address.'),
                  title: z
                    .string()
                    .min(1)
                    .optional()
                    .describe('What it is; the address when left out.'),
                })
                .strict(),
            )
            .max(MAX_FINISH_LINKS)
            .optional()
            .describe('Where the finished work is.'),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, { summary, links, ...task }) {
        const finished = await agentWork.finish(actor, task, { summary, links });
        return {
          task: taskSummary(finished.task, actor),
          message: messageSummary(finished.message),
          links: finished.links.map(assetSummary),
          needsReview: finished.needsReview,
        };
      },
      projectOf: (output) => output.task.projectId,
      taskOf: (output) => output.task.id,
      session: 'finish',
    }),
  ];
}
