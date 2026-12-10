import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { MAX_NOTE_LENGTH } from '../../domain/notes.js';
import { ACTOR_CHANNELS } from '../../domain/users.js';
import type { NoteService, NoteView } from '../../services/notes.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { PersonSchema, toPerson } from './invitations.js';

const NoteSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    taskId: z.uuid(),
    author: PersonSchema.nullable().openapi({
      description: 'Who wrote it. A deleted account shows as "Deleted user".',
    }),
    body: z.string().openapi({
      description: 'Markdown. Render it as untrusted text.',
      example: 'Exported at 4K, 24 fps. The grade is `grades/spring.cube`.',
    }),
    via: z.enum(ACTOR_CHANNELS).openapi({
      description:
        "How it was written: `web` in the app, `claude_code` by the author's own Claude Code.",
    }),
    createdAt: z.iso.datetime(),
  })
  .openapi('Note');

const NotePageSchema = z
  .object({ items: z.array(NoteSchema), nextCursor: z.string().nullable() })
  .openapi('NotePage');

const NewNoteSchema = z
  .strictObject({
    body: z.string().openapi({
      description: `Markdown, up to ${MAX_NOTE_LENGTH} characters; not blank.`,
      example: 'Exported at 4K, 24 fps.',
    }),
  })
  .openapi('NewNote');

const TaskParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
  taskId: z.uuid().openapi({ param: { name: 'taskId', in: 'path' } }),
});

const listNotes = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/notes',
  tags: ['Tasks'],
  summary: "A task's notes",
  description:
    'What people, and their own Claude Code, left on the task for whoever works on it next: ' +
    'newest first. Every member reads them.',
  request: { params: TaskParamsSchema, query: PageQuerySchema },
  responses: {
    200: {
      description: 'A page of notes.',
      content: { 'application/json': { schema: NotePageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

const addNote = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/tasks/{taskId}/notes',
  tags: ['Tasks'],
  summary: 'Add a note to a task',
  description:
    'Any member may, on the web or through their own Claude Code. A note stays as written: ' +
    'add another to correct it. It reaches the activity feed, and notifies nobody.',
  request: {
    params: TaskParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewNoteSchema } } },
  },
  responses: {
    201: {
      description: 'The new note.',
      content: { 'application/json': { schema: NoteSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

function toNote({ note, author }: NoteView): z.infer<typeof NoteSchema> {
  return {
    id: note.id,
    projectId: note.projectId,
    taskId: note.taskId,
    author: toPerson(author),
    body: note.body,
    via: note.via,
    createdAt: note.createdAt.toISOString(),
  };
}

export function registerNoteRoutes(app: OpenAPIHono<AppEnv>, notes: NoteService): void {
  app.openapi(listNotes, async (c) => {
    const { projectId, taskId } = c.req.valid('param');
    const page = await notes.list(actorOf(c), projectId, taskId, c.req.valid('query'));
    return c.json({ items: page.items.map(toNote), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(addNote, async (c) => {
    const { projectId, taskId } = c.req.valid('param');
    const added = await notes.add(actorOf(c), projectId, taskId, c.req.valid('json'));
    return c.json(toNote(added), 201);
  });
}
