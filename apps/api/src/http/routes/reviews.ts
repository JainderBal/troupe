import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { MAX_REVIEW_COMMENT_LENGTH, piecesOf, REVIEW_DECISIONS } from '../../domain/reviews.js';
import { taskRef } from '../../domain/tasks.js';
import type {
  ApprovalView,
  DeliverablesView,
  ReviewOutcome,
  ReviewService,
  ReviewView,
} from '../../services/reviews.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { PersonSchema, toPerson } from './invitations.js';
import { SubmissionSummarySchema, toSummary } from './submissions.js';
import { DeliverableSchema } from './terms.js';

const ReviewSchema = z
  .object({
    id: z.uuid(),
    submissionId: z.uuid(),
    revision: z.int().openapi({ description: 'The revision it is about.', example: 1 }),
    reviewer: PersonSchema.nullable().openapi({ description: 'The owner who gave it.' }),
    decision: z.enum(REVIEW_DECISIONS).openapi({
      description:
        '`approve` the revision, or `request_changes`, which sends the work back for a new ' +
        'revision.',
    }),
    comment: z.string().nullable().openapi({
      description: 'Markdown, or null. Asking for changes always says which.',
      example: 'Tighten the first 5 seconds, and add the captions.',
    }),
    selfApproval: z.boolean().openapi({
      description:
        "Its submitter's own approval, as the project's only owner, which the review policy " +
        'allowed.',
    }),
    createdAt: z.iso.datetime(),
  })
  .openapi('Review', { description: "An owner's review of one revision, kept as it was given." });

const ApprovalSchema = z
  .object({
    revision: z.int().openapi({ description: 'Its latest revision, which approvals are for.' }),
    required: z.int().openapi({
      description:
        'How many approvals approve it: as many as the review policy asks, of the owners other ' +
        'than its submitter, or all of them when there are fewer.',
      example: 1,
    }),
    selfApproval: z.boolean().openapi({
      description:
        "Whether its submitter approves it themselves, as the project's only owner, which the " +
        'review policy allows.',
    }),
    approvedBy: z.array(PersonSchema).openapi({
      description: 'Whose approvals of the latest revision count, in the order given.',
    }),
    waitingOn: z.array(PersonSchema).openapi({
      description:
        'The owners whose approval would count and who have not given it. Empty, with nothing ' +
        "approved, when nobody can approve it: its submitter is the project's only owner and " +
        "the review policy doesn't let them.",
    }),
  })
  .openapi('Approval', {
    description: 'Where the approval of work open for review stands, under the owners now.',
  });

const approvalField = ApprovalSchema.nullable().openapi({
  description: 'Where its approval stands while it is open for review; null otherwise.',
});

const ReviewOutcomeSchema = z
  .object({
    review: ReviewSchema,
    submission: SubmissionSummarySchema.openapi({ description: 'The submission as it is now.' }),
    approval: approvalField,
  })
  .openapi('ReviewOutcome', { description: 'The review, and what it did.' });

const ReviewListSchema = z
  .object({
    items: z.array(ReviewSchema).openapi({ description: "Every revision's, the latest first." }),
    approval: approvalField,
  })
  .openapi('ReviewList');

const NewReviewSchema = z
  .strictObject({
    revision: z.int().openapi({
      description: 'The revision you reviewed: its latest, or the review is refused.',
      example: 1,
    }),
    decision: z.enum(REVIEW_DECISIONS),
    comment: z
      .string()
      .nullable()
      .optional()
      .openapi({
        description:
          `Markdown, up to ${MAX_REVIEW_COMMENT_LENGTH} characters. Asking for changes needs ` +
          'one, saying what to change.',
        example: 'Tighten the first 5 seconds, and add the captions.',
      }),
  })
  .openapi('NewReview');

const ApprovedWorkSchema = z
  .object({
    submissionId: z.uuid(),
    task: z
      .object({
        id: z.uuid(),
        ref: z.string().openapi({ example: 'T-12' }),
        title: z.string(),
      })
      .openapi({ description: 'The task it was handed in on.' }),
    submittedBy: PersonSchema.nullable().openapi({
      description:
        "Who handed it in: the deliverable's member, or whoever finished it in their place.",
    }),
    revision: z.int().openapi({ description: 'The revision approved: its last.' }),
    pieces: z.int().openapi({
      description: 'The links and files of that revision: the pieces it delivers.',
      example: 1,
    }),
    approvedAt: z.iso.datetime(),
  })
  .openapi('ApprovedWork', { description: 'Approved work that counts towards a deliverable.' });

const DeliverableProgressSchema = z
  .object({
    deliverable: DeliverableSchema,
    delivered: z.int().openapi({
      description: 'The pieces approved towards its quantity, whoever handed them in.',
      example: 1,
    }),
    complete: z
      .boolean()
      .openapi({ description: 'Whether as many pieces were approved as it asks for.' }),
    approved: z
      .array(ApprovedWorkSchema)
      .openapi({ description: 'The approved work that counts towards it, oldest first.' }),
  })
  .openapi('DeliverableProgress');

const MemberProgressSchema = z
  .object({
    userId: z.uuid(),
    member: PersonSchema.nullable(),
    complete: z.boolean().openapi({ description: 'Whether each of their deliverables is.' }),
    deliverables: z
      .array(DeliverableProgressSchema)
      .openapi({ description: "Theirs, in the agreement's order." }),
  })
  .openapi('MemberProgress', {
    description: "A member's agreed deliverables, and how far each is.",
  });

const DeliverablesSchema = z
  .object({
    agreement: z
      .object({ id: z.uuid(), version: z.int() })
      .nullable()
      .openapi({ description: 'The agreement in force; null before any.' }),
    members: z.array(MemberProgressSchema).openapi({
      description: "Each member the agreement asks for a deliverable, in the agreement's order.",
    }),
  })
  .openapi('Deliverables');

const ProjectParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
});

const SubmissionParamsSchema = ProjectParamsSchema.extend({
  submissionId: z.string().openapi({ param: { name: 'submissionId', in: 'path' } }),
});

const createReview = createRoute({
  method: 'post',
  path: '/api/v1/projects/{projectId}/submissions/{submissionId}/reviews',
  tags: ['Reviews'],
  summary: 'Review work handed in',
  description:
    'Owners only, by hand in the web app: no agent reviews. Name the revision you reviewed; ' +
    'only its latest is reviewed (409 `stale_revision`, with `details.currentRevision`). ' +
    '`request_changes` needs a comment: it sends the work back, and its task moves to the top ' +
    'of `in_progress`. An approval counts for its revision alone, once per owner (409 ' +
    '`already_approved`). Once as many owners as the review policy asks approve it, other than ' +
    'its submitter, it is approved: its task moves to `done` and its part counts as delivered. ' +
    "A project's only owner approves their own work when the policy allows it, and the " +
    'approval is flagged (403 `self_approval_off` when it does not); any other submitter is ' +
    'reviewed by other owners (403 `own_submission`). While the rule checks find something ' +
    'blocking in the revision, approving it waits for its submitter to escalate it (409 ' +
    '`blocking_findings`, with the codes in `details.codes`); asking for changes never waits. ' +
    'Send an Idempotency-Key so a retry does not review it twice.',
  request: {
    params: SubmissionParamsSchema,
    body: { required: true, content: { 'application/json': { schema: NewReviewSchema } } },
  },
  responses: {
    201: {
      description: 'The review, and the submission as it is now.',
      content: { 'application/json': { schema: ReviewOutcomeSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 422, 429, 502),
  },
});

const listReviews = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/submissions/{submissionId}/reviews',
  tags: ['Reviews'],
  summary: 'Read the reviews of work handed in',
  request: { params: SubmissionParamsSchema },
  responses: {
    200: {
      description: 'Its reviews, and where its approval stands.',
      content: { 'application/json': { schema: ReviewListSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const getDeliverables = createRoute({
  method: 'get',
  path: '/api/v1/projects/{projectId}/deliverables',
  tags: ['Reviews'],
  summary: "See what each member's part asks for, and what is delivered",
  description:
    'Under the agreement in force. Only approved work counts: each link and file of an ' +
    "approved revision is one piece towards a deliverable's quantity, whoever handed it in.",
  request: { params: ProjectParamsSchema },
  responses: {
    200: {
      description: "Each member's progress.",
      content: { 'application/json': { schema: DeliverablesSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

/** Reviews of deliveries (#34), and what they deliver. */
export function registerReviewRoutes(app: OpenAPIHono<AppEnv>, reviews: ReviewService): void {
  app.openapi(createReview, async (c) => {
    const { projectId, submissionId } = c.req.valid('param');
    const outcome = await reviews.review(actorOf(c), projectId, submissionId, c.req.valid('json'));
    return c.json(toOutcome(outcome), 201);
  });

  app.openapi(listReviews, async (c) => {
    const { projectId, submissionId } = c.req.valid('param');
    const view = await reviews.reviews(actorOf(c), projectId, submissionId);
    return c.json({ items: view.reviews.map(toReview), approval: toApproval(view.approval) }, 200);
  });

  app.openapi(getDeliverables, async (c) => {
    const view = await reviews.deliverables(actorOf(c), c.req.valid('param').projectId);
    return c.json(toDeliverables(view), 200);
  });
}

function toReview({ review, reviewer }: ReviewView): z.infer<typeof ReviewSchema> {
  return {
    id: review.id,
    submissionId: review.submissionId,
    revision: review.revision,
    reviewer: toPerson(reviewer),
    decision: review.decision,
    comment: review.comment,
    selfApproval: review.selfApproval,
    createdAt: review.createdAt.toISOString(),
  };
}

function toApproval(approval: ApprovalView | null): z.infer<typeof ApprovalSchema> | null {
  if (approval === null) return null;
  return {
    revision: approval.revision,
    required: approval.required,
    selfApproval: approval.selfApproval,
    approvedBy: approval.approvedBy.flatMap((user) => toPerson(user) ?? []),
    waitingOn: approval.waitingOn.flatMap((user) => toPerson(user) ?? []),
  };
}

function toOutcome(outcome: ReviewOutcome): z.infer<typeof ReviewOutcomeSchema> {
  return {
    review: toReview(outcome.review),
    submission: toSummary(outcome.submission),
    approval: toApproval(outcome.approval),
  };
}

function toDeliverables(view: DeliverablesView): z.infer<typeof DeliverablesSchema> {
  return {
    agreement: view.agreement,
    members: view.members.map((member) => ({
      userId: member.userId,
      member: toPerson(member.member),
      complete: member.complete,
      deliverables: member.deliverables.map((part) => ({
        deliverable: part.deliverable,
        delivered: part.delivered,
        complete: part.complete,
        approved: part.approved.map(({ submission, revision, task, submitter }) => ({
          submissionId: submission.id,
          task: { id: task.id, ref: taskRef(task), title: task.title },
          submittedBy: toPerson(submitter),
          revision: revision.number,
          pieces: piecesOf(revision),
          approvedAt: submission.updatedAt.toISOString(),
        })),
      })),
    })),
  };
}
