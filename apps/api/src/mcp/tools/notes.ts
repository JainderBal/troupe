import { z } from 'zod';
import { MAX_NOTE_LENGTH } from '../../domain/notes.js';
import type { NoteView } from '../../services/notes.js';
import { defineTool, type AgentTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';
import { pageInput } from './paging.js';
import { personSummary, taskPointer, taskSummary } from './tasks.js';

/** A note as tools show it: who left it and how, and its words, marked. */
function noteSummary({ note, author }: NoteView) {
  return {
    id: note.id,
    author: author === null ? null : personSummary(author),
    via: note.via,
    body: untrusted(note.body),
    createdAt: note.createdAt.toISOString(),
  };
}

/** Notes on tasks (#29), for the person's own Claude Code. */
export function noteTools({ agentWork, notes }: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'add_note',
      title: 'Leave a note on a task',
      description:
        'Leaves a note on a task for whoever works on it next, the person included: what was ' +
        'done and how (settings, file names, where things are), what was decided, what is ' +
        'left. Every member reads notes; they stay with the task and notify nobody. ' +
        'Conversation goes in its thread, with post_update.',
      input: z
        .object({
          ...taskPointer,
          body: z
            .string()
            .min(1)
            .describe(`Markdown, at most ${String(MAX_NOTE_LENGTH)} characters.`),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, { body, ...pointer }) {
        const task = await agentWork.resolve(actor, pointer);
        const added = await notes.add(actor, task.projectId, task.id, { body });
        return { task: taskSummary(task, actor), note: noteSummary(added) };
      },
      projectOf: (output) => output.task.projectId,
      taskOf: (output) => output.task.id,
    }),
    defineTool({
      name: 'read_notes',
      title: "Read a task's notes",
      description:
        'Reads the notes people and their Claude Code left on a task, newest first. Read them ' +
        'before picking up work someone else started. When `nextCursor` is not null, pass it as ' +
        '`cursor` for older notes.',
      input: z.object({ ...taskPointer, ...pageInput }).strict(),
      readOnly: true,
      async run({ actor }, { limit, cursor, ...pointer }) {
        const task = await agentWork.resolve(actor, pointer);
        const page = await notes.list(actor, task.projectId, task.id, { limit, cursor });
        return {
          task: taskSummary(task, actor),
          notes: page.items.map(noteSummary),
          nextCursor: page.nextCursor,
        };
      },
      projectOf: (output) => output.task.projectId,
      taskOf: (output) => output.task.id,
    }),
  ];
}
