import { z } from 'zod';
import type { Asset } from '../../domain/assets.js';
import type { Finding } from '../../domain/checks.js';
import {
  MAX_REVISION_FILES,
  MAX_REVISION_LINKS,
  MAX_REVISION_NOTE_LENGTH,
} from '../../domain/submissions.js';
import { taskRef } from '../../domain/tasks.js';
import type { ChecksView } from '../../services/checks.js';
import type { SubmissionView } from '../../services/submissions.js';
import { type AgentTool, defineTool, type McpServices } from '../registry.js';
import { untrusted } from '../untrusted.js';
import { assetSummary, taskPointer } from './tasks.js';

/** A file as these tools show it: what it is called, its type and size. Its bytes stay in Troupe. */
export function fileSummary(asset: Asset) {
  return {
    id: asset.id,
    status: asset.status,
    title: untrusted(asset.title),
    name: untrusted(asset.file?.name ?? null),
    mediaType: asset.file?.mediaType ?? null,
    size: asset.file?.size ?? null,
  };
}

/** What Troupe's rules found (#35): Troupe's own words, so they come bare. */
function ruleFinding(finding: Finding) {
  return {
    severity: finding.severity,
    code: finding.code,
    message: finding.message,
    target: finding.target,
  };
}

/** The rule checks on the latest revision, as the tools show them. */
export function checksSummary(checks: ChecksView) {
  return {
    findings: checks.findings.map(ruleFinding),
    blocking: [...checks.blocking],
    held: checks.held,
    escalated: checks.escalation !== null,
  };
}

/** Work handed in, as the tools show it: where it stands, and its latest revision, marked. */
function submissionSummary({ submission, task, revisions }: SubmissionView) {
  const latest = revisions[0];
  return {
    id: submission.id,
    projectId: submission.projectId,
    task: { ref: taskRef(task), id: task.id, title: untrusted(task.title), status: task.status },
    deliverableKey: submission.deliverableKey,
    status: submission.status,
    revision: submission.currentRevision,
    latest:
      latest === undefined
        ? null
        : {
            note: untrusted(latest.revision.note),
            links: latest.revision.links.map((link) => untrusted(link)),
            files: latest.files.map(assetSummary),
            via: latest.revision.via,
            submittedAt: latest.revision.submittedAt.toISOString(),
          },
  };
}

/** Handing in a task's work (#33), for its assignee's own Claude Code. */
export function submissionTools({
  agentWork,
  assets,
  checks,
  submissions,
}: McpServices): AgentTool[] {
  return [
    defineTool({
      name: 'request_upload',
      title: 'Request a file upload',
      description:
        "Plans uploading a small file to a task's project, such as a file to hand in with " +
        "submit_deliverable. Returns the file's id and where to send it: one PUT of the file's " +
        'bytes to `upload.url`, with exactly `upload.headers`, before `upload.expiresAt` (for ' +
        'example `curl -X PUT --upload-file <path>` with each header as `-H`). Then call ' +
        'complete_upload. Never upload a video: hand in a link to it instead.',
      input: z
        .object({
          ...taskPointer,
          filename: z
            .string()
            .min(1)
            .describe("The file's name, with the extension of its type, as in cover.png."),
          contentType: z
            .string()
            .min(1)
            .optional()
            .describe("Its media type, such as image/png; its extension's when left out."),
          size: z.number().int().min(1).describe('Its size in bytes, exactly.'),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, { filename, contentType, size, ...pointer }) {
        const task = await agentWork.resolve(actor, pointer);
        const ticket = await assets.requestUpload(actor, task.projectId, {
          filename,
          contentType,
          size,
        });
        return {
          projectId: task.projectId,
          taskId: task.id,
          file: fileSummary(ticket.asset),
          upload: {
            method: ticket.upload.method,
            url: ticket.upload.url,
            headers: { ...ticket.upload.headers },
            expiresAt: ticket.upload.expiresAt.toISOString(),
          },
        };
      },
      projectOf: (output) => output.projectId,
      taskOf: (output) => output.taskId,
    }),
    defineTool({
      name: 'complete_upload',
      title: 'Complete a file upload',
      description:
        'Completes an upload once its PUT has gone through. Troupe checks the stored file is the ' +
        "one announced, and it joins the project's files; hand it in by its id with " +
        'submit_deliverable. A file that does not match is refused: send it again, then complete ' +
        'it.',
      input: z
        .object({
          ...taskPointer,
          assetId: z.uuid().describe("The file's id, as request_upload gave it."),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, { assetId, ...pointer }) {
        const task = await agentWork.resolve(actor, pointer);
        const asset = await assets.complete(actor, task.projectId, assetId);
        return { projectId: task.projectId, taskId: task.id, file: fileSummary(asset) };
      },
      projectOf: (output) => output.projectId,
      taskOf: (output) => output.taskId,
    }),
    defineTool({
      name: 'submit_deliverable',
      title: "Hand in a task's work",
      description:
        'Hands in the finished work of a task assigned to the person that needs review: links ' +
        'to it, such as its post or an unlisted video, and small files completed with ' +
        'complete_upload, with a note for the reviewers. The first time opens a submission and ' +
        'moves the task into review. While it is under review, or the owners asked for changes, ' +
        'it hands in a new revision. Videos go as links, never as files. The answer says what ' +
        "Troupe's rule checks find in it, such as a deliverable short of its quantity: a " +
        '`blocking` finding holds its approval until the person escalates it in Troupe. Only ' +
        'people approve work, in Troupe.',
      input: z
        .object({
          ...taskPointer,
          note: z
            .string()
            .nullable()
            .optional()
            .describe(
              `What it is and what reviewers should know, in Markdown, at most ${String(MAX_REVISION_NOTE_LENGTH)} characters.`,
            ),
          links: z
            .array(z.string().min(1))
            .max(MAX_REVISION_LINKS)
            .optional()
            .describe('https links to the work.'),
          assetIds: z
            .array(z.uuid())
            .max(MAX_REVISION_FILES)
            .optional()
            .describe('Files to hand in, by the ids complete_upload gave.'),
        })
        .strict(),
      readOnly: false,
      async run({ actor }, { note, links, assetIds, ...pointer }) {
        const task = await agentWork.resolve(actor, pointer);
        const view = await submissions.deliver(actor, task.projectId, task.id, {
          note,
          links,
          assetIds,
        });
        const checked = await checks.findings(actor, task.projectId, view.submission.id);
        return { ...submissionSummary(view), checks: checksSummary(checked) };
      },
      projectOf: (output) => output.projectId,
      taskOf: (output) => output.task.id,
      session: 'finish',
    }),
  ];
}
