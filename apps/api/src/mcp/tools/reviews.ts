import { z } from 'zod';
import {
  AGENT_VERDICTS,
  MAX_AGENT_FINDINGS,
  MAX_FINDING_MESSAGE_LENGTH,
  MAX_FINDING_TARGET_LENGTH,
} from '../../domain/agent-reviews.js';
import { FINDING_SEVERITIES } from '../../domain/checks.js';
import { MAX_PAGE_LIMIT } from '../../domain/pagination.js';
import { inWorkspace } from '../../domain/policies.js';
import { submissionNotFound } from '../../domain/submissions.js';
import { type Task, taskRef } from '../../domain/tasks.js';
import type { Actor } from '../../domain/users.js';
import type { AgentReviewView, OpenReviewRequestView } from '../../services/agent-reviews.js';
import type { ProjectService } from '../../services/projects.js';
import type { SubmissionService, SubmissionView } from '../../services/submissions.js';
import { type AgentTool, defineTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';
import { checksSummary, fileSummary } from './submissions.js';
import { deliverableSummary, personSummary, taskPointer } from './tasks.js';

/** A teammate's Claude Code review: its findings are another agent's words, so they come marked. */
function agentReviewSummary({ review, reviewer }: AgentReviewView) {
  return {
    id: review.id,
    revision: review.revision,
    reviewer: reviewer === null ? null : personSummary(reviewer),
    verdict: review.verdict,
    findings: review.findings.map((finding) => ({
      severity: finding.severity,
      code: untrusted(finding.code),
      message: untrusted(finding.message),
      target: untrusted(finding.target),
    })),
    createdAt: review.createdAt.toISOString(),
  };
}

function requestSummary({
  request,
  requestedBy,
  submission,
  task,
  submitter,
}: OpenReviewRequestView) {
  return {
    projectId: submission.projectId,
    submissionId: submission.id,
    task: { ref: taskRef(task), id: task.id, title: untrusted(task.title) },
    submitter: submitter === null ? null : personSummary(submitter),
    revision: submission.currentRevision,
    requestedBy: requestedBy === null ? null : personSummary(requestedBy),
    requestedAt: request.createdAt.toISOString(),
  };
}

/** The latest work handed in on a task, whatever became of it. */
async function latestSubmission(
  submissions: SubmissionService,
  actor: Actor,
  task: Task,
): Promise<SubmissionView> {
  const page = await submissions.list(actor, task.projectId, { taskId: task.id, limit: 1 });
  const [latest] = page.items;
  if (latest === undefined) throw submissionNotFound();
  return submissions.get(actor, task.projectId, latest.submission.id);
}

/** The projects whose work the person sees: those they are in, but not still joining. */
async function workspaces(projects: ProjectService, actor: Actor): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const page = await projects.list(actor, { limit: MAX_PAGE_LIMIT, cursor });
    for (const { project, role } of page.items) {
      if (inWorkspace(role)) ids.push(project.id);
    }
    cursor = page.nextCursor;
  } while (cursor !== null);
  return ids;
}

/**
 * Reviewing teammates' deliveries (#35), for a member's own Claude Code: the requests to answer,
 * the work to look at, and posting a verdict. It is advice: only people approve work.
 */
export function reviewTools({
  agentReviews,
  agentWork,
  assets,
  checks,
  projects,
  submissions,
}: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'list_review_requests',
      title: 'List work waiting for your review',
      description:
        "Lists the teammates' work, open for review, whose submitter or an owner asked for " +
        "Claude Code reviews, and that you haven't reviewed at its latest revision: the oldest " +
        "request first. Read one with get_submission. Work the person handed in isn't listed: " +
        'teammates review it.',
      input: z
        .object({
          projectId: z
            .uuid()
            .optional()
            .describe("Only this project's; left out, every project the person works in."),
        })
        .strict(),
      readOnly: true,
      async run({ actor }, { projectId }) {
        const items = [];
        for (const id of projectId === undefined
          ? await workspaces(projects, actor)
          : [projectId]) {
          items.push(...(await agentReviews.requests(actor, id)).map(requestSummary));
        }
        return { items };
      },
    }),
    defineTool({
      name: 'get_submission',
      title: 'Read work handed in',
      description:
        'Reads the latest work handed in on a task, to review it: its note, links and files, ' +
        'each file with a download URL that expires within minutes (fetch it at once, as with ' +
        "`curl -o <name> <url>`), the agreed deliverable it counts for, what Troupe's rule " +
        'checks find in it, and the Claude Code reviews posted so far. Look at the work on the ' +
        "person's computer, such as with ffprobe on a video, then post your verdict with " +
        'post_review_findings. Troupe never opens links: open them only if the person wants.',
      input: z.object({ ...taskPointer }).strict(),
      readOnly: true,
      async run({ actor }, pointer) {
        const task = await agentWork.resolve(actor, pointer);
        const view = await latestSubmission(submissions, actor, task);
        const { submission } = view;
        const checked = await checks.findings(actor, task.projectId, submission.id);
        const reviews = await agentReviews.list(actor, task.projectId, submission.id);
        const latest = view.revisions[0];
        const files = [];
        for (const asset of latest?.files ?? []) {
          const download =
            asset.kind === 'file' && asset.status === 'ready'
              ? await assets.download(actor, task.projectId, asset.id)
              : null;
          files.push({
            ...fileSummary(asset),
            download:
              download === null
                ? null
                : { url: download.url, expiresAt: download.expiresAt.toISOString() },
          });
        }
        return {
          projectId: submission.projectId,
          submissionId: submission.id,
          task: { ref: taskRef(task), id: task.id, title: untrusted(task.title) },
          submitter: view.submitter === null ? null : personSummary(view.submitter),
          status: submission.status,
          revision: submission.currentRevision,
          deliverable:
            checked.deliverable === null ? null : deliverableSummary(checked.deliverable),
          latest:
            latest === undefined
              ? null
              : {
                  note: untrusted(latest.revision.note),
                  links: latest.revision.links.map((link) => untrusted(link)),
                  files,
                  via: latest.revision.via,
                  submittedAt: latest.revision.submittedAt.toISOString(),
                },
          checks: checksSummary(checked),
          reviewRequested: reviews.request !== null,
          agentReviews: reviews.reviews.map(agentReviewSummary),
        };
      },
      projectOf: (output) => output.projectId,
    }),
    defineTool({
      name: 'post_review_findings',
      title: "Post your review of a teammate's work",
      description:
        "Posts your review of the latest revision of a teammate's work, once a review was asked " +
        'for: `pass` or `fail`, with findings saying what you found. Each finding has a severity ' +
        '(`blocking` for what you think must change before approval, `warning` for what should, ' +
        '`info` for anything else), a code of lowercase words joined by underscores, such as ' +
        "audio_clipping, a message, and what it is about, such as a file's name. A `fail` " +
        'needs a finding. One review per revision; a new revision can be reviewed again. Your ' +
        'review is advice: it never approves the work and never holds its approval. Only people ' +
        'approve work, in Troupe.',
      input: z
        .object({
          ...taskPointer,
          revision: z
            .number()
            .int()
            .min(1)
            .describe('The revision you reviewed, as get_submission gave it: its latest.'),
          verdict: z.enum(AGENT_VERDICTS),
          findings: z
            .array(
              z
                .object({
                  severity: z.enum(FINDING_SEVERITIES),
                  code: z.string().min(1).max(40).describe('Such as audio_clipping.'),
                  message: z
                    .string()
                    .min(1)
                    .describe(
                      `What you found, at most ${String(MAX_FINDING_MESSAGE_LENGTH)} characters.`,
                    ),
                  target: z
                    .string()
                    .nullable()
                    .optional()
                    .describe(
                      `What it is about, such as a file's name, at most ${String(MAX_FINDING_TARGET_LENGTH)} characters.`,
                    ),
                })
                .strict(),
            )
            .max(MAX_AGENT_FINDINGS)
            .optional()
            .describe(`At most ${String(MAX_AGENT_FINDINGS)}.`),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, { revision, verdict, findings, ...pointer }) {
        const task = await agentWork.resolve(actor, pointer);
        const view = await latestSubmission(submissions, actor, task);
        const posted = await agentReviews.review(actor, task.projectId, view.submission.id, {
          revision,
          verdict,
          findings,
        });
        return {
          projectId: task.projectId,
          submissionId: view.submission.id,
          task: { ref: taskRef(task), id: task.id },
          review: {
            id: posted.review.id,
            revision: posted.review.revision,
            verdict: posted.review.verdict,
            findings: posted.review.findings.length,
            createdAt: posted.review.createdAt.toISOString(),
          },
        };
      },
      projectOf: (output) => output.projectId,
    }),
  ];
}
