import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { MAX_APPLICANT_NOTE_LENGTH } from '../../domain/applicant-notes.js';
import { ACTOR_CHANNELS } from '../../domain/users.js';
import type { ApplicantNoteService, ApplicantNoteView } from '../../services/applicant-notes.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { PersonSchema, toPerson } from './invitations.js';

const ApplicantNoteSchema = z
  .object({
    id: z.uuid(),
    applicationId: z.uuid(),
    author: PersonSchema.nullable().openapi({
      description: 'Who wrote it. A deleted account shows as "Deleted user".',
    }),
    body: z.string().openapi({
      description: 'Markdown. Render it as untrusted text.',
      example: 'Quick to reply. Ask about night shoots.',
    }),
    via: z.enum(ACTOR_CHANNELS).openapi({
      description:
        "How it was written: `web` in the app, `claude_code` by the author's own Claude Code.",
    }),
    createdAt: z.iso.datetime(),
  })
  .openapi('ApplicantNote', {
    description: "An owner's note on an application. Its applicant never sees it.",
  });

const ApplicantNotePageSchema = z
  .object({ items: z.array(ApplicantNoteSchema), nextCursor: z.string().nullable() })
  .openapi('ApplicantNotePage');

const NewApplicantNoteSchema = z
  .strictObject({
    body: z.string().openapi({
      description: `Markdown, up to ${MAX_APPLICANT_NOTE_LENGTH} characters; not blank.`,
      example: 'Quick to reply. Ask about night shoots.',
    }),
  })
  .openapi('NewApplicantNote');

const ApplicationParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
  applicationId: z.uuid().openapi({ param: { name: 'applicationId', in: 'path' } }),
});

const OWN_APPLICATION =
  'Nobody reads or writes the notes on their own application (403 `own_application`).';

const listApplicantNotes = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/applications/{applicationId}/notes',
  tags: ['Applications'],
  summary: 'The notes on an application',
  description:
    "What the project's owners, and their own Claude Code, made of the application: newest " +
    `first. Owners only; the applicant never sees them. ${OWN_APPLICATION}`,
  request: { params: ApplicationParamsSchema, query: PageQuerySchema },
  responses: {
    200: {
      description: 'A page of notes.',
      content: { 'application/json': { schema: ApplicantNotePageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 422, 429, 502),
  },
});

const addApplicantNote = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/applications/{applicationId}/notes',
  tags: ['Applications'],
  summary: 'Add a note on an application',
  description:
    'Owners only, on the web or through their own Claude Code, on an application in any status. ' +
    'A note stays as written: add another to correct it. It reaches the owners in the activity ' +
    `feed, and notifies nobody. ${OWN_APPLICATION}`,
  request: {
    params: ApplicationParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewApplicantNoteSchema } } },
  },
  responses: {
    201: {
      description: 'The new note.',
      content: { 'application/json': { schema: ApplicantNoteSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

function toApplicantNote({ note, author }: ApplicantNoteView): z.infer<typeof ApplicantNoteSchema> {
  return {
    id: note.id,
    applicationId: note.applicationId,
    author: toPerson(author),
    body: note.body,
    via: note.via,
    createdAt: note.createdAt.toISOString(),
  };
}

export function registerApplicantNoteRoutes(
  app: OpenAPIHono<AppEnv>,
  notes: ApplicantNoteService,
): void {
  app.openapi(listApplicantNotes, async (c) => {
    const { projectId, applicationId } = c.req.valid('param');
    const page = await notes.list(actorOf(c), projectId, applicationId, c.req.valid('query'));
    return c.json({ items: page.items.map(toApplicantNote), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(addApplicantNote, async (c) => {
    const { projectId, applicationId } = c.req.valid('param');
    const added = await notes.add(actorOf(c), projectId, applicationId, c.req.valid('json'));
    return c.json(toApplicantNote(added), 201);
  });
}
