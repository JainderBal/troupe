import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import {
  MAX_REQUIRED_OWNER_APPROVALS,
  MAX_REVISION_FILES,
  MAX_REVISION_LINKS,
  MAX_REVISION_NOTE_LENGTH,
  MAX_REVISIONS,
  type ReviewPolicy,
  SUBMISSION_STATUSES,
  WITHDRAW_REASONS,
} from '../../domain/submissions.js';
import { TASK_STATUSES, taskRef } from '../../domain/tasks.js';
import { ACTOR_CHANNELS } from '../../domain/users.js';
import type {
  SubmissionService,
  SubmissionSummary,
  SubmissionView,
} from '../../services/submissions.js';
import { actorOf } from '../middleware/authentication.js';
import { PageQuerySchema, problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import {
  ETagHeaderSchema,
  IfMatchHeaderSchema,
  setETag,
  versionFromIfMatch,
} from '../versioning.js';
import { AssetSchema, toAsset } from './assets.js';
import { PersonSchema, toPerson } from './invitations.js';

const ReviewPolicySchema = z
  .object({
    requiredOwnerApprovals: z
      .number()
      .int()
      .openapi({
        description:
          'How many owners approve a delivery, besides whoever handed it in: at least 1, and no ' +
          "more than the project's owners.",
        example: 1,
      }),
    allowSoleOwnerSelfApproval: z.boolean().openapi({
      description:
        "Whether a project's only owner may approve the work they handed in themselves. Their " +
        'approval then shows as their own.',
      example: true,
    }),
    updatedBy: z
      .uuid()
      .nullable()
      .openapi({ description: "Who changed it last; null for Troupe's." }),
    updatedAt: z.iso.datetime().nullable(),
    version: z
      .number()
      .int()
      .openapi({
        description:
          "Troupe's own policy is version 1. Also sent as the ETag: send it back in If-Match to " +
          'change it.',
        example: 1,
      }),
  })
  .openapi('ReviewPolicy', { description: "How the project's deliveries are approved (#34)." });

const ReviewPolicyChangesSchema = z
  .strictObject({
    requiredOwnerApprovals: z
      .number()
      .int()
      .optional()
      .openapi({
        description: `1 to ${MAX_REQUIRED_OWNER_APPROVALS}, and no more than the project's owners.`,
      }),
    allowSoleOwnerSelfApproval: z.boolean().optional(),
  })
  .openapi('ReviewPolicyChanges', { description: 'Each field left out stays as it is.' });

const RevisionSchema = z
  .object({
    number: z.number().int().openapi({ example: 1 }),
    note: z.string().nullable().openapi({
      description: 'Markdown, or null. Render it as untrusted text.',
      example: 'The cut for the trailer, 1:12, with captions burnt in.',
    }),
    links: z.array(z.string()).openapi({
      description:
        'https links to the work, in the order handed in. Troupe never opens them: show them as ' +
        'untrusted links.',
      example: ['https://youtu.be/nightmarket'],
    }),
    files: z.array(AssetSchema).openapi({
      description:
        "The project's files handed in with it, in order; one deleted since is left out. " +
        '`…/assets/{assetId}/download` gives a URL for each.',
    }),
    via: z.enum(ACTOR_CHANNELS).openapi({
      description: "`web` in the app, `claude_code` by the submitter's own Claude Code.",
    }),
    submittedAt: z.iso.datetime(),
  })
  .openapi('Revision', { description: 'One handing-in of the work, kept as it was.' });

const submissionFields = {
  id: z.uuid(),
  projectId: z.uuid(),
  task: z
    .object({
      id: z.uuid(),
      ref: z.string().openapi({ example: 'T-12' }),
      title: z.string(),
      status: z.enum(TASK_STATUSES),
    })
    .openapi('SubmittedTask', { description: 'The task it was handed in on, as it is now.' }),
  deliverableKey: z
    .string()
    .nullable()
    .openapi({
      description:
        'The agreed deliverable it counts for, as of its latest revision; null when its task works ' +
        'towards none.',
      example: 'trailer',
    }),
  submittedBy: PersonSchema.nullable().openapi({
    description: "The task's assignee, who handed it in. Only they send new revisions.",
  }),
  status: z.enum(SUBMISSION_STATUSES).openapi({
    description:
      '`open`: waiting for review. `changes_requested`: owners asked for changes, which a new ' +
      'revision answers. `approved`, or `withdrawn`.',
  }),
  currentRevision: z.number().int().openapi({ description: 'Its latest revision.', example: 1 }),
  withdrawnReason: z
    .enum(WITHDRAW_REASONS)
    .nullable()
    .openapi({
      description:
        'Why it was withdrawn; null unless it was. `withdrawn` by its submitter or an owner; by ' +
        'Troupe when its task went to someone else (`reassigned`), no longer needed review ' +
        '(`review_waived`), or its submitter left the project (`submitter_left`).',
    }),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  version: z.number().int(),
};

export const SubmissionSummarySchema = z
  .object(submissionFields)
  .openapi('SubmissionSummary', { description: "A member's work, handed in for review." });

const SubmissionSchema = z
  .object({
    ...submissionFields,
    revisions: z
      .array(RevisionSchema)
      .openapi({ description: 'Every revision, the latest first.' }),
  })
  .openapi('Submission', {
    description: "A member's work, handed in for review, with every revision.",
  });

const SubmissionPageSchema = z
  .object({ items: z.array(SubmissionSummarySchema), nextCursor: z.string().nullable() })
  .openapi('SubmissionPage');

const deliveryFields = {
  note: z
    .string()
    .nullable()
    .optional()
    .openapi({
      description:
        `Markdown, up to ${MAX_REVISION_NOTE_LENGTH} characters: what it is, and what ` +
        'reviewers should know.',
      example: 'The cut for the trailer, 1:12, with captions burnt in.',
    }),
  links: z
    .array(z.string())
    .optional()
    .openapi({
      description:
        `Up to ${MAX_REVISION_LINKS} https links to the work, such as its post or an unlisted ` +
        'video. A video is handed in as a link, never as a file.',
      example: ['https://youtu.be/nightmarket'],
    }),
  assetIds: z
    .array(z.string())
    .optional()
    .openapi({
      description:
        `Up to ${MAX_REVISION_FILES} of the project's files, uploaded and completed ` +
        '(`…/assets/uploads`). No videos.',
    }),
};

const NewSubmissionSchema = z
  .strictObject({ taskId: z.uuid(), ...deliveryFields })
  .openapi('NewSubmission', { description: 'At least one link or file.' });

const NewRevisionSchema = z
  .strictObject(deliveryFields)
  .openapi('NewRevision', { description: 'At least one link or file.' });

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const SubmissionParamsSchema = ProjectParamsSchema.extend({
  submissionId: z.string().openapi({ param: { name: 'submissionId', in: 'path' } }),
});

const SubmissionsQuerySchema = PageQuerySchema.extend({
  status: z.enum(SUBMISSION_STATUSES).optional().openapi({ description: 'Only these.' }),
  taskId: z.uuid().optional().openapi({ description: 'Only those on this task.' }),
  submittedBy: z.uuid().optional().openapi({ description: 'Only those this person handed in.' }),
});

const submissionResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: SubmissionSchema } },
});

const policyResponse = (description: string) => ({
  description,
  headers: ETagHeaderSchema,
  content: { 'application/json': { schema: ReviewPolicySchema } },
});

const getReviewPolicy = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/review-policy',
  tags: ['Submissions'],
  summary: 'How deliveries are approved',
  description: "Troupe's own until the owners change it. The ETag is its version.",
  request: { params: ProjectParamsSchema },
  responses: {
    200: policyResponse('The review policy.'),
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const updateReviewPolicy = createRoute({
  method: 'patch',
  path: '/api/v1/projects/{projectId}/review-policy',
  tags: ['Submissions'],
  summary: 'Change how deliveries are approved',
  description:
    'Owners only, in the web app, as of the version in If-Match. 422 `review_policy_invalid` ' +
    'for approvals out of range. The same policy again changes nothing.',
  request: {
    params: ProjectParamsSchema,
    headers: IfMatchHeaderSchema,
    body: {
      required: true,
      content: { 'application/json': { schema: ReviewPolicyChangesSchema } },
    },
  },
  responses: {
    200: policyResponse('The review policy.'),
    ...problemResponses(400, 401, 403, 404, 409, 412, 422, 429, 502),
  },
});

const createSubmission = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/submissions',
  tags: ['Submissions'],
  summary: "Hand in a task's work",
  description:
    'Only the task’s assignee, for a task that needs review, also through their own Claude Code. ' +
    'The task moves to the top of `in_review`, which only review moves it out of. A task with ' +
    'work under review already takes a new revision instead (409 `submission_exists`, with ' +
    '`details.submissionId`). Every rule broken is reported at once (422 ' +
    '`submission_invalid`). Send an Idempotency-Key so a retry does not hand it in twice.',
  request: {
    params: ProjectParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewSubmissionSchema } } },
  },
  responses: {
    201: submissionResponse('Handed in, open for review.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const listSubmissions = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/submissions',
  tags: ['Submissions'],
  summary: 'List the work handed in',
  description: 'Newest first. When `nextCursor` is not null, send it as `cursor` for more.',
  request: { params: ProjectParamsSchema, query: SubmissionsQuerySchema },
  responses: {
    200: {
      description: 'A page of submissions.',
      content: { 'application/json': { schema: SubmissionPageSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const getSubmission = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/submissions/{submissionId}',
  tags: ['Submissions'],
  summary: 'Read work handed in',
  request: { params: SubmissionParamsSchema },
  responses: {
    200: submissionResponse('The submission, with every revision.'),
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const createRevision = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/submissions/{submissionId}/revisions',
  tags: ['Submissions'],
  summary: 'Hand in a new revision',
  description:
    `Only its submitter, while it is under way, up to ${MAX_REVISIONS} revisions. It is open ` +
    'for review again, and its task moves back to the top of `in_review`. Send an ' +
    'Idempotency-Key so a retry does not hand it in twice.',
  request: {
    params: SubmissionParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewRevisionSchema } } },
  },
  responses: {
    201: submissionResponse('The submission, with the new revision first.'),
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const withdrawSubmission = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/submissions/{submissionId}/withdraw',
  tags: ['Submissions'],
  summary: 'Withdraw work handed in',
  description:
    'Its submitter, or an owner, in the web app, while it is under way. A task in review goes ' +
    'back to the top of `in_progress`.',
  request: { params: SubmissionParamsSchema },
  responses: {
    200: submissionResponse('The submission, withdrawn.'),
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

/** Deliveries (#33) and how they are approved. */
export function registerSubmissionRoutes(
  app: OpenAPIHono<AppEnv>,
  submissions: SubmissionService,
): void {
  app.openapi(getReviewPolicy, async (c) => {
    const policy = await submissions.reviewPolicy(actorOf(c), c.req.valid('param').projectId);
    setETag(c, policy.version);
    return c.json(toPolicy(policy), 200);
  });

  app.openapi(updateReviewPolicy, async (c) => {
    const { projectId } = c.req.valid('param');
    const version = versionFromIfMatch(c.req.valid('header')['if-match']);
    const policy = await submissions.setReviewPolicy(
      actorOf(c),
      projectId,
      c.req.valid('json'),
      version,
    );
    setETag(c, policy.version);
    return c.json(toPolicy(policy), 200);
  });

  app.openapi(createSubmission, async (c) => {
    const { projectId } = c.req.valid('param');
    const { taskId, ...delivery } = c.req.valid('json');
    const view = await submissions.submit(actorOf(c), projectId, taskId, delivery);
    return c.json(toSubmission(view), 201);
  });

  app.openapi(listSubmissions, async (c) => {
    const page = await submissions.list(
      actorOf(c),
      c.req.valid('param').projectId,
      c.req.valid('query'),
    );
    return c.json({ items: page.items.map(toSummary), nextCursor: page.nextCursor }, 200);
  });

  app.openapi(getSubmission, async (c) => {
    const { projectId, submissionId } = c.req.valid('param');
    return c.json(toSubmission(await submissions.get(actorOf(c), projectId, submissionId)), 200);
  });

  app.openapi(createRevision, async (c) => {
    const { projectId, submissionId } = c.req.valid('param');
    const view = await submissions.revise(actorOf(c), projectId, submissionId, c.req.valid('json'));
    return c.json(toSubmission(view), 201);
  });

  app.openapi(withdrawSubmission, async (c) => {
    const { projectId, submissionId } = c.req.valid('param');
    const view = await submissions.withdraw(actorOf(c), projectId, submissionId);
    return c.json(toSubmission(view), 200);
  });
}

function toPolicy(policy: ReviewPolicy): z.infer<typeof ReviewPolicySchema> {
  return {
    requiredOwnerApprovals: policy.requiredOwnerApprovals,
    allowSoleOwnerSelfApproval: policy.allowSoleOwnerSelfApproval,
    updatedBy: policy.updatedBy,
    updatedAt: policy.updatedAt?.toISOString() ?? null,
    version: policy.version,
  };
}

export function toSummary({
  submission,
  task,
  submitter,
}: SubmissionSummary): z.infer<typeof SubmissionSummarySchema> {
  return {
    id: submission.id,
    projectId: submission.projectId,
    task: { id: task.id, ref: taskRef(task), title: task.title, status: task.status },
    deliverableKey: submission.deliverableKey,
    submittedBy: toPerson(submitter),
    status: submission.status,
    currentRevision: submission.currentRevision,
    withdrawnReason: submission.withdrawnReason,
    createdAt: submission.createdAt.toISOString(),
    updatedAt: submission.updatedAt.toISOString(),
    version: submission.version,
  };
}

function toSubmission(view: SubmissionView): z.infer<typeof SubmissionSchema> {
  return {
    ...toSummary(view),
    revisions: view.revisions.map(({ revision, files }) => ({
      number: revision.number,
      note: revision.note,
      links: [...revision.links],
      files: files.map(toAsset),
      via: revision.via,
      submittedAt: revision.submittedAt.toISOString(),
    })),
  };
}
