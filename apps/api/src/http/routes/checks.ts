import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { AGENT_VERDICTS } from '../../domain/agent-reviews.js';
import { type Finding, FINDING_SEVERITIES, FINDING_SOURCES } from '../../domain/checks.js';
import type {
  AgentReviewService,
  AgentReviewView,
  ReviewRequestView,
} from '../../services/agent-reviews.js';
import type { ChecksView, CheckService } from '../../services/checks.js';
import { actorOf } from '../middleware/authentication.js';
import { problemResponses } from '../schemas.js';
import type { AppEnv } from '../types.js';
import { PersonSchema, toPerson } from './invitations.js';
import { SubmissionSummarySchema, toSummary } from './submissions.js';
import { DeliverableSchema } from './terms.js';

const FindingSchema = z
  .object({
    source: z.enum(FINDING_SOURCES).openapi({
      description: "`rules`, Troupe's own checks; or `agent`, a teammate's Claude Code.",
    }),
    severity: z.enum(FINDING_SEVERITIES).openapi({
      description:
        'Only a `blocking` finding from the rules holds approval, until the submitter ' +
        'escalates the work.',
    }),
    code: z.string().openapi({ example: 'incomplete' }),
    message: z.string().openapi({
      description: "From `agent`, the agent's own words: show them as text.",
      example: 'This brings its deliverable to 2 of the 3 pieces it asks for.',
    }),
    target: z.string().nullable().openapi({
      description: 'What in the delivery it is about, as `links.0`; null for all of it.',
      example: null,
    }),
  })
  .openapi('Finding', { description: 'Something a check found in a delivery.' });

const ChecksSchema = z
  .object({
    submissionId: z.uuid(),
    revision: z.int().openapi({ description: 'Its latest revision, which the rules read.' }),
    deliverable: DeliverableSchema.nullable().openapi({
      description:
        'The agreed deliverable it counts for, as the agreement in force has it; null when it ' +
        "counts for none, or for one the agreement doesn't have.",
    }),
    findings: z.array(FindingSchema).openapi({
      description:
        "What Troupe's rules find in it now, under the agreement in force: worked out on " +
        'every read, so a new revision or a new agreement shows at once.',
    }),
    blocking: z.array(z.string()).openapi({
      description: 'The codes of its blocking findings, each once.',
      example: ['deliverable_not_agreed'],
    }),
    held: z.boolean().openapi({
      description:
        'Whether approval waits: something blocks it, and its submitter has not escalated ' +
        'this revision.',
    }),
    escalation: z
      .object({
        codes: z.array(z.string()).openapi({ description: 'The blocking findings it overrides.' }),
        escalatedBy: PersonSchema.nullable(),
        createdAt: z.iso.datetime(),
      })
      .nullable()
      .openapi({ description: "Its submitter's escalation of the latest revision; or null." }),
  })
  .openapi('Checks', { description: "The rule checks on a submission's latest revision." });

const EscalationOutcomeSchema = z
  .object({
    submission: SubmissionSummarySchema.openapi({
      description: 'The submission as it is now: approved, when the approvals given meet the rule.',
    }),
    checks: ChecksSchema,
  })
  .openapi('EscalationOutcome');

const ReviewRequestSchema = z
  .object({
    id: z.uuid(),
    submissionId: z.uuid(),
    requestedBy: PersonSchema.nullable().openapi({
      description: 'Its submitter, or an owner.',
    }),
    createdAt: z.iso.datetime(),
  })
  .openapi('ReviewRequest', {
    description:
      "A request that teammates' Claude Code review a submission: one per submission, open " +
      'while the work is open for review.',
  });

const AgentReviewSchema = z
  .object({
    id: z.uuid(),
    submissionId: z.uuid(),
    revision: z.int().openapi({ description: 'The revision it is about.', example: 1 }),
    reviewer: PersonSchema.nullable().openapi({
      description: 'The member whose Claude Code posted it.',
    }),
    verdict: z.enum(AGENT_VERDICTS),
    findings: z.array(FindingSchema).openapi({ description: 'Each from `agent`, as posted.' }),
    createdAt: z.iso.datetime(),
  })
  .openapi('AgentReview', {
    description:
      "A teammate's Claude Code review of one revision: advice, which never approves work or " +
      'holds its approval.',
  });

const AgentReviewListSchema = z
  .object({
    request: ReviewRequestSchema.nullable().openapi({
      description: 'The request for reviews, once someone made it; null before.',
    }),
    items: z
      .array(AgentReviewSchema)
      .openapi({ description: "Every revision's, the latest first." }),
  })
  .openapi('AgentReviewList');

const SubmissionParamsSchema = z.object({
  projectId: z.uuid().openapi({ param: { name: 'projectId', in: 'path' } }),
  submissionId: z.string().openapi({ param: { name: 'submissionId', in: 'path' } }),
});

const base = '/api/v1/projects/{projectId}/submissions/{submissionId}';

const getFindings = createRoute({
  method: 'get',
  path: `${base}/findings`,
  tags: ['Checks'],
  summary: 'See what the rule checks find in work handed in',
  description:
    "Troupe's rules read the latest revision under the agreement in force: a deliverable the " +
    "agreement doesn't have blocks approval; falling short of a deliverable's quantity, or a " +
    "first hand-in after the task's or the deliverable's due date (in the project's time zone), " +
    'is a warning; going past the quantity is info, and so is each link, which Troupe never ' +
    'opens.',
  request: { params: SubmissionParamsSchema },
  responses: {
    200: {
      description: 'Its checks.',
      content: { 'application/json': { schema: ChecksSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

const escalate = createRoute({
  method: 'post',
  path: `${base}/escalate`,
  tags: ['Checks'],
  summary: 'Ask the owners to decide despite the checks',
  description:
    'Its submitter only, by hand in the web app, once per revision (409 `already_escalated`), ' +
    'while the work is open for review and the rules find something blocking in its latest ' +
    'revision (409 `nothing_to_escalate`). The owners then approve it or ask for changes as ' +
    'usual, and the approval that approves it records the findings it overrode. Approvals ' +
    'already given that meet the rule approve it at once. A new revision is checked afresh.',
  request: { params: SubmissionParamsSchema },
  responses: {
    200: {
      description: 'The submission as it is now, and its checks.',
      content: { 'application/json': { schema: EscalationOutcomeSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const requestReviews = createRoute({
  method: 'post',
  path: `${base}/review-requests`,
  tags: ['Checks'],
  summary: "Ask teammates' Claude Code to review work handed in",
  description:
    'Its submitter or an owner, by hand in the web app. Every other member whose Claude Code ' +
    'is connected then sees the request (`list_review_requests`) while the work is open for ' +
    'review, and may post one review of each revision: advice, never an approval. Asking again ' +
    'gives the request made already.',
  request: { params: SubmissionParamsSchema },
  responses: {
    201: {
      description: 'The request, made now.',
      content: { 'application/json': { schema: ReviewRequestSchema } },
    },
    200: {
      description: 'The request made already.',
      content: { 'application/json': { schema: ReviewRequestSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 409, 429, 502),
  },
});

const listAgentReviews = createRoute({
  method: 'get',
  path: `${base}/agent-reviews`,
  tags: ['Checks'],
  summary: "Read teammates' Claude Code reviews of work handed in",
  request: { params: SubmissionParamsSchema },
  responses: {
    200: {
      description: 'The request for reviews, and the reviews.',
      content: { 'application/json': { schema: AgentReviewListSchema } },
    },
    ...problemResponses(400, 401, 403, 404, 429, 502),
  },
});

/** Checks on deliveries (#35): the rules' findings, escalation and Claude Code reviews. */
export function registerCheckRoutes(
  app: OpenAPIHono<AppEnv>,
  checks: CheckService,
  agentReviews: AgentReviewService,
): void {
  app.openapi(getFindings, async (c) => {
    const { projectId, submissionId } = c.req.valid('param');
    return c.json(toChecks(await checks.findings(actorOf(c), projectId, submissionId)), 200);
  });

  app.openapi(escalate, async (c) => {
    const { projectId, submissionId } = c.req.valid('param');
    const outcome = await checks.escalate(actorOf(c), projectId, submissionId);
    return c.json(
      { submission: toSummary(outcome.submission), checks: toChecks(outcome.checks) },
      200,
    );
  });

  app.openapi(requestReviews, async (c) => {
    const { projectId, submissionId } = c.req.valid('param');
    const outcome = await agentReviews.request(actorOf(c), projectId, submissionId);
    return outcome.created ? c.json(toRequest(outcome), 201) : c.json(toRequest(outcome), 200);
  });

  app.openapi(listAgentReviews, async (c) => {
    const { projectId, submissionId } = c.req.valid('param');
    const view = await agentReviews.list(actorOf(c), projectId, submissionId);
    return c.json(
      {
        request: view.request === null ? null : toRequest(view.request),
        items: view.reviews.map(toAgentReview),
      },
      200,
    );
  });
}

function toFinding(finding: Finding): z.infer<typeof FindingSchema> {
  return {
    source: finding.source,
    severity: finding.severity,
    code: finding.code,
    message: finding.message,
    target: finding.target,
  };
}

function toChecks(view: ChecksView): z.infer<typeof ChecksSchema> {
  return {
    submissionId: view.submissionId,
    revision: view.revision,
    deliverable: view.deliverable,
    findings: view.findings.map(toFinding),
    blocking: [...view.blocking],
    held: view.held,
    escalation:
      view.escalation === null
        ? null
        : {
            codes: [...view.escalation.codes],
            escalatedBy: toPerson(view.escalatedBy),
            createdAt: view.escalation.createdAt.toISOString(),
          },
  };
}

function toRequest({
  request,
  requestedBy,
}: ReviewRequestView): z.infer<typeof ReviewRequestSchema> {
  return {
    id: request.id,
    submissionId: request.submissionId,
    requestedBy: toPerson(requestedBy),
    createdAt: request.createdAt.toISOString(),
  };
}

function toAgentReview({ review, reviewer }: AgentReviewView): z.infer<typeof AgentReviewSchema> {
  return {
    id: review.id,
    submissionId: review.submissionId,
    revision: review.revision,
    reviewer: toPerson(reviewer),
    verdict: review.verdict,
    findings: review.findings.map(toFinding),
    createdAt: review.createdAt.toISOString(),
  };
}
