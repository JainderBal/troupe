import { describe, expect, it } from 'vitest';
import { paymentMetadata } from '../domain/ledger.js';
import { newPayout } from '../domain/payouts.js';
import type { RateLimitHit, RateLimitStore } from '../ports/rate-limit.js';
import { MemoryRateLimitStore } from '../infra/memory-rate-limit-store.js';
import { openCancelRequest } from '../testing/cancel-requests.js';
import { openCost } from '../testing/costs.js';
import { createTestApp } from '../testing/http.js';
import { signedInAs } from '../testing/identity.js';
import { addMember } from '../testing/projects.js';
import { isPublicApiPath } from './middleware/authentication.js';
import { openApiDocument } from './openapi.js';
import type { Problem } from './problem.js';

/**
 * The route permission matrix (#13): every operation in the OpenAPI document says who may call it,
 * and which rate limits it counts against (#57), and the server agrees. A new route fails here
 * until it is added to `EXPECTATIONS`.
 */

/**
 * Anyone; any signed-in user; anyone in a project, those still joining it too (#94); its members,
 * owners too; its owners only.
 */
type Access = 'public' | 'signed-in' | 'joining' | 'member' | 'owner';

/** The levels that need a place in the project. */
const IN_PROJECT: readonly Access[] = ['joining', 'member', 'owner'];

/**
 * The rate limits a route counts against beyond the per-address one on all of `/api` (#57): per
 * person on profiles and handles, so nobody walks them, and on exports of one's data (#58); per
 * address on a page's link, on what makes a Checkout in Stripe, and on privacy requests by email.
 */
type Limit = 'lookup' | 'page' | 'pledge' | 'purchase' | 'export' | 'privacy';

/**
 * Ids for the path and body: a real project, member, invitation, task, checklist item, channel,
 * message, file and task proposal in the project tests. Each caller gets a task (an ops task, with
 * one item), a message, a file and a pending proposal of their own, so one caller deleting or
 * deciding theirs leaves the next one theirs.
 */
interface Ids {
  readonly projectId: string;
  readonly memberId: string;
  readonly invitationId: string;
  readonly taskId: string;
  readonly itemId: string;
  readonly channelId: string;
  readonly messageId: string;
  readonly assetId: string;
  readonly proposalId: string;
  readonly roleId: string;
  readonly applicationId: string;
  readonly fileId: string;
  /** A task assigned to the caller that needs review, with nothing handed in yet (#33). */
  readonly reviewTaskId: string;
  /** Work the caller handed in on another task, under review. */
  readonly submissionId: string;
  /** A payment into the project, recorded from Stripe (#39). */
  readonly incomeId: string;
  /** Ada's open request to cancel the project (#99). */
  readonly cancelRequestId: string;
  /** A task the caller created, which they may propose a cost for (#42). */
  readonly ownTaskId: string;
  /** Ada's open cost, which she and Grace share (#42). */
  readonly costId: string;
  /** The project's first payout, waiting for everyone's approval (#40). */
  readonly payoutId: string;
  /** Ada's draft offer, at version 1 (#38). */
  readonly offerId: string;
  /** What Ada declared of the brand deal the terms say lands with her, not paid in yet (#100). */
  readonly settleUpId: string;
}

interface Expectation {
  readonly access: Access;
  /** A body that passes validation, so the request reaches the permission check. */
  readonly body?: (ids: Ids) => unknown;
  /** A query that passes validation, likewise. */
  readonly query?: Readonly<Record<string, string>>;
  /**
   * A write that only records the caller's own reading (#22): it goes on in a done project, as
   * reads do.
   */
  readonly readsWhenDone?: boolean;
  /**
   * A write of the `privacy` kind, which only takes something out of reach (#90): it goes on in a
   * done project, though it can still be refused for reasons of its own.
   */
  readonly privacy?: boolean;
  /**
   * A write of the `ledger` kind (#39): money still comes and goes once the work is over, so it
   * goes on in a done project, as reads do.
   */
  readonly ledger?: boolean;
  /**
   * With `ledger`: a write that still goes on in a done project, but can be refused there for a
   * reason of its own, as a cost's receipt is until its money is released (#44).
   */
  readonly refusable?: boolean;
  /** The limits it counts against beyond the per-address one (#57). */
  readonly limits?: readonly Limit[];
}

const EXPECTATIONS: Readonly<Record<string, Expectation>> = {
  'GET /healthz': { access: 'public' },
  'GET /readyz': { access: 'public' },
  'GET /api/v1/meta': { access: 'public' },
  'POST /api/webhooks/clerk': { access: 'public' },
  'POST /api/webhooks/stripe': { access: 'public' },
  'POST /api/webhooks/stripe/connect': { access: 'public' },
  'GET /api/dev/mailbox': { access: 'public' },
  'DELETE /api/dev/mailbox': { access: 'public' },
  'GET /api/v1/me': { access: 'signed-in' },
  'PATCH /api/v1/me/profile': { access: 'signed-in' },
  'PUT /api/v1/me/social-links': { access: 'signed-in' },
  'GET /api/v1/handles/{handle}/availability': { access: 'signed-in', limits: ['lookup'] },
  'GET /api/v1/handles/{handle}/lookup': { access: 'signed-in', limits: ['lookup'] },
  'GET /api/v1/creators/{handle}': { access: 'signed-in', limits: ['lookup'] },
  'GET /api/v1/creators': { access: 'signed-in', limits: ['lookup'] },
  'GET /api/v1/creators/{handle}/credits': { access: 'signed-in', limits: ['lookup'] },
  'GET /api/v1/me/credits': { access: 'signed-in' },
  'PATCH /api/v1/me/credits/{creditId}': { access: 'signed-in', body: () => ({ hidden: true }) },
  'GET /api/v1/me/security-events': { access: 'signed-in' },
  'POST /api/v1/me/data-exports': { access: 'signed-in', limits: ['export'] },
  'GET /api/v1/me/data-exports': { access: 'signed-in' },
  'GET /api/v1/me/data-exports/{exportId}/download': { access: 'signed-in' },
  'DELETE /api/v1/me': { access: 'signed-in' },
  'POST /api/v1/public/privacy/requests': {
    access: 'public',
    body: () => ({ email: 'someone@example.com', kind: 'export' }),
    limits: ['privacy'],
  },
  'POST /api/v1/public/privacy/requests/confirm': {
    access: 'public',
    body: () => ({ token: TOKEN }),
    limits: ['privacy'],
  },
  'GET /api/v1/projects': { access: 'signed-in' },
  'POST /api/v1/projects': { access: 'signed-in' },
  'GET /api/v1/projects/{projectId}': { access: 'joining' },
  'PATCH /api/v1/projects/{projectId}': { access: 'owner', body: () => ({ title: 'Renamed' }) },
  'DELETE /api/v1/projects/{projectId}': { access: 'owner' },
  'GET /api/v1/projects/{projectId}/permissions': { access: 'joining' },
  'GET /api/v1/projects/{projectId}/members': { access: 'joining' },
  'PATCH /api/v1/projects/{projectId}/members/{memberId}': {
    access: 'owner',
    body: () => ({ role: 'member' }),
  },
  'DELETE /api/v1/projects/{projectId}/members/{memberId}': { access: 'owner' },
  'GET /api/v1/projects/{projectId}/members/me/referral': { access: 'joining' },
  'GET /api/v1/projects/{projectId}/members/me': { access: 'joining' },
  // Taking yourself off the project page (#92) goes on in a done project; going on it doesn't.
  'PATCH /api/v1/projects/{projectId}/members/me': {
    access: 'joining',
    body: () => ({ showOnPage: false }),
    privacy: true,
  },
  'POST /api/v1/projects/{projectId}/leave': { access: 'joining' },
  'POST /api/v1/projects/{projectId}/transfer-ownership': {
    access: 'owner',
    body: ({ memberId }) => ({ memberId }),
  },
  'GET /api/v1/projects/{projectId}/invitations': { access: 'member' },
  'POST /api/v1/projects/{projectId}/invitations': {
    access: 'member',
    body: () => ({ email: 'another@example.com' }),
  },
  'POST /api/v1/projects/{projectId}/invitations/{invitationId}/approve': { access: 'owner' },
  'POST /api/v1/projects/{projectId}/invitations/{invitationId}/revoke': { access: 'owner' },
  'POST /api/v1/projects/{projectId}/invitations/{invitationId}/resend': { access: 'owner' },
  'GET /api/v1/me/invitations': { access: 'signed-in' },
  'POST /api/v1/invitations/{invitationId}/accept': { access: 'signed-in' },
  'POST /api/v1/invitations/{invitationId}/decline': { access: 'signed-in' },
  'POST /api/v1/invitations/claim': { access: 'signed-in', body: () => ({ token: TOKEN }) },
  'POST /api/v1/public/invitations/preview': { access: 'public', body: () => ({ token: TOKEN }) },
  'GET /api/v1/public/pages/{token}': { access: 'public', limits: ['page'] },
  'GET /api/v1/projects/{projectId}/terms/draft': { access: 'joining' },
  'GET /api/v1/projects/{projectId}/terms/proposals': { access: 'joining' },
  'POST /api/v1/projects/{projectId}/terms/proposals': {
    access: 'joining',
    body: () => ({ deliverables: [], split: [] }),
  },
  'GET /api/v1/projects/{projectId}/terms/proposals/{version}': { access: 'joining' },
  'POST /api/v1/projects/{projectId}/terms/proposals/{version}/accept': { access: 'joining' },
  'POST /api/v1/projects/{projectId}/terms/proposals/{version}/decline': { access: 'joining' },
  // Members withdraw their own proposals (Grace proposed it); owners any. Someone still joining
  // withdraws their own too (#94), but this one is Grace's.
  'POST /api/v1/projects/{projectId}/terms/proposals/{version}/withdraw': { access: 'member' },
  'GET /api/v1/projects/{projectId}/terms/proposals/{version}/diff': { access: 'joining' },
  'POST /api/v1/projects/{projectId}/activate': { access: 'owner' },
  'POST /api/v1/projects/{projectId}/complete': { access: 'owner' },
  'GET /api/v1/projects/{projectId}/page': { access: 'owner' },
  'POST /api/v1/projects/{projectId}/page/open': { access: 'owner' },
  'POST /api/v1/projects/{projectId}/page/close': { access: 'owner', privacy: true },
  'POST /api/v1/projects/{projectId}/page/rotate': { access: 'owner', privacy: true },
  'GET /api/v1/projects/{projectId}/page/visits': { access: 'owner' },
  'GET /api/v1/projects/{projectId}/roles': { access: 'joining' },
  'POST /api/v1/projects/{projectId}/roles': {
    access: 'owner',
    body: () => ({ title: 'Colourist', pay: { kind: 'credit' } }),
  },
  'PATCH /api/v1/projects/{projectId}/roles/{roleId}': {
    access: 'owner',
    body: () => ({ title: 'Lead editor' }),
  },
  'POST /api/v1/projects/{projectId}/roles/{roleId}/close': { access: 'owner' },
  'POST /api/v1/projects/{projectId}/roles/{roleId}/reopen': { access: 'owner' },
  'POST /api/v1/projects/{projectId}/roles/{roleId}/move': {
    access: 'owner',
    body: () => ({ afterId: null }),
  },
  'GET /api/v1/projects/{projectId}/agreements': { access: 'joining' },
  'GET /api/v1/projects/{projectId}/agreements/current': { access: 'joining' },
  'GET /api/v1/projects/{projectId}/agreements/at': {
    access: 'joining',
    query: { time: '2100-01-01T00:00:00Z' },
  },
  'GET /api/v1/projects/{projectId}/agreements/{version}': { access: 'joining' },
  'GET /api/v1/projects/{projectId}/activity': { access: 'member' },
  'POST /api/v1/projects/{projectId}/tasks': {
    access: 'member',
    body: () => ({ title: 'Matrix task' }),
  },
  'GET /api/v1/projects/{projectId}/tasks': { access: 'member' },
  'GET /api/v1/projects/{projectId}/tasks/{taskId}': { access: 'member' },
  // Grace created the tasks, so as a member she changes, moves and deletes them; owners any.
  'PATCH /api/v1/projects/{projectId}/tasks/{taskId}': {
    access: 'member',
    body: () => ({ title: 'Renamed' }),
  },
  'POST /api/v1/projects/{projectId}/tasks/{taskId}/move': {
    access: 'member',
    body: () => ({ status: 'in_progress', afterId: null }),
  },
  'DELETE /api/v1/projects/{projectId}/tasks/{taskId}': { access: 'member' },
  'GET /api/v1/me/tasks': { access: 'signed-in' },
  'GET /api/v1/projects/{projectId}/lanes/me': { access: 'member' },
  'GET /api/v1/projects/{projectId}/tasks/{taskId}/ops': { access: 'member' },
  // Grace created the ops tasks, so as a member she sets their details and checklists.
  'PUT /api/v1/projects/{projectId}/tasks/{taskId}/ops': {
    access: 'member',
    body: () => ({ category: 'venue', vendor: null, budgetNote: null }),
  },
  'POST /api/v1/projects/{projectId}/tasks/{taskId}/checklist': {
    access: 'member',
    body: () => ({ text: 'Matrix step' }),
  },
  'PATCH /api/v1/projects/{projectId}/tasks/{taskId}/checklist/{itemId}': {
    access: 'member',
    body: () => ({ done: true }),
  },
  'POST /api/v1/projects/{projectId}/tasks/{taskId}/checklist/{itemId}/move': {
    access: 'member',
    body: () => ({ afterId: null }),
  },
  'DELETE /api/v1/projects/{projectId}/tasks/{taskId}/checklist/{itemId}': { access: 'member' },
  'GET /api/v1/projects/{projectId}/task-proposals': { access: 'member' },
  'POST /api/v1/projects/{projectId}/task-proposals': {
    access: 'member',
    body: () => ({ proposals: [{ title: 'Matrix proposal' }] }),
  },
  'POST /api/v1/projects/{projectId}/task-proposals/{proposalId}/accept': { access: 'member' },
  'POST /api/v1/projects/{projectId}/task-proposals/{proposalId}/reject': { access: 'member' },
  'GET /api/v1/projects/{projectId}/tasks/{taskId}/notes': { access: 'member' },
  'POST /api/v1/projects/{projectId}/tasks/{taskId}/notes': {
    access: 'member',
    body: () => ({ body: 'Matrix note' }),
  },
  'GET /api/v1/projects/{projectId}/tasks/{taskId}/claude-code-command': { access: 'member' },
  'GET /api/v1/projects/{projectId}/agent-activity': { access: 'member' },
  'GET /api/v1/projects/{projectId}/briefs': { access: 'member' },
  'POST /api/v1/projects/{projectId}/briefs': { access: 'owner' },
  'GET /api/v1/projects/{projectId}/income': { access: 'member' },
  'GET /api/v1/projects/{projectId}/income/{incomeId}': { access: 'member' },
  'GET /api/v1/projects/{projectId}/ledger': { access: 'member' },
  'GET /api/v1/projects/{projectId}/money': { access: 'member' },
  'GET /api/v1/projects/{projectId}/money.csv': { access: 'member' },
  'GET /api/v1/projects/{projectId}/reconciliations': { access: 'member' },
  'POST /api/v1/projects/{projectId}/reconciliations': { access: 'owner', ledger: true },
  'GET /api/v1/projects/{projectId}/channels': { access: 'member' },
  'GET /api/v1/projects/{projectId}/channels/{channelId}/messages': { access: 'member' },
  'POST /api/v1/projects/{projectId}/channels/{channelId}/messages': {
    access: 'member',
    body: () => ({ body: 'Matrix message' }),
  },
  // Each caller wrote the message they edit or delete: only its author edits it, owners too.
  'PATCH /api/v1/projects/{projectId}/channels/{channelId}/messages/{messageId}': {
    access: 'member',
    body: () => ({ body: 'Edited' }),
  },
  'DELETE /api/v1/projects/{projectId}/channels/{channelId}/messages/{messageId}': {
    access: 'member',
  },
  'POST /api/v1/projects/{projectId}/channels/{channelId}/read': {
    access: 'member',
    readsWhenDone: true,
  },
  'POST /api/v1/projects/{projectId}/channels/read': { access: 'member', readsWhenDone: true },
  'GET /api/v1/me/unread': { access: 'signed-in' },
  'POST /api/v1/projects/{projectId}/assets/uploads': {
    access: 'member',
    body: () => ({ filename: 'cover.png', contentType: 'image/png', size: 64 }),
  },
  // Each caller completes, deletes and attaches a ready file they uploaded.
  'POST /api/v1/projects/{projectId}/assets/{assetId}/complete': { access: 'member' },
  'POST /api/v1/projects/{projectId}/assets/links': {
    access: 'member',
    body: () => ({ url: 'https://example.com/brief' }),
  },
  'GET /api/v1/projects/{projectId}/assets': { access: 'member' },
  'GET /api/v1/projects/{projectId}/assets/{assetId}': { access: 'member' },
  'GET /api/v1/projects/{projectId}/assets/{assetId}/download': { access: 'member' },
  'DELETE /api/v1/projects/{projectId}/assets/{assetId}': { access: 'member' },
  'GET /api/v1/projects/{projectId}/tasks/{taskId}/attachments': { access: 'member' },
  'PUT /api/v1/projects/{projectId}/tasks/{taskId}/attachments/{assetId}': { access: 'member' },
  'DELETE /api/v1/projects/{projectId}/tasks/{taskId}/attachments/{assetId}': {
    access: 'member',
  },
  // The local storage driver's signed URLs carry their own token: browsers send no session.
  'PUT /api/v1/uploads/{token}': { access: 'public' },
  'GET /api/v1/downloads/{token}': { access: 'public' },
  'POST /api/v1/realtime/tickets': { access: 'signed-in' },
  // Streams check their single-use ticket themselves: `EventSource` cannot send a session.
  'GET /api/v1/realtime/projects/{projectId}/stream': { access: 'public' },
  'GET /api/v1/realtime/me/stream': { access: 'public' },
  // Applying goes through a page's link, signed in; deciding is the owners'.
  'POST /api/v1/pages/{token}/uploads': {
    access: 'signed-in',
    body: () => ({ filename: 'Reel.png', size: PNG.length }),
    limits: ['page'],
  },
  'POST /api/v1/pages/{token}/uploads/{assetId}/complete': {
    access: 'signed-in',
    limits: ['page'],
  },
  'POST /api/v1/pages/{token}/applications': {
    access: 'signed-in',
    body: (ids) => ({ roleId: ids.roleId }),
    limits: ['page'],
  },
  'GET /api/v1/me/applications': { access: 'signed-in' },
  'GET /api/v1/me/applications/{applicationId}': { access: 'signed-in' },
  'POST /api/v1/me/applications/{applicationId}/withdraw': { access: 'signed-in' },
  'GET /api/v1/me/applications/{applicationId}/files/{fileId}/download': { access: 'signed-in' },
  'GET /api/v1/projects/{projectId}/applications': { access: 'owner' },
  'GET /api/v1/projects/{projectId}/applications/{applicationId}': { access: 'owner' },
  'POST /api/v1/projects/{projectId}/applications/{applicationId}/decline': { access: 'owner' },
  'POST /api/v1/projects/{projectId}/applications/{applicationId}/accept': { access: 'owner' },
  'GET /api/v1/projects/{projectId}/applications/{applicationId}/files/{fileId}/download': {
    access: 'owner',
  },
  'GET /api/v1/projects/{projectId}/applications/{applicationId}/notes': { access: 'owner' },
  'POST /api/v1/projects/{projectId}/applications/{applicationId}/notes': {
    access: 'owner',
    body: () => ({ body: 'Strong reel.' }),
  },
  'GET /api/v1/projects/{projectId}/kit': { access: 'joining' },
  'PUT /api/v1/projects/{projectId}/kit/template': {
    access: 'owner',
    body: () => ({ autoDmKeyword: null, dmText: null, pitchCaption: null, releaseCaption: null }),
  },
  'PATCH /api/v1/projects/{projectId}/kit/me': {
    access: 'joining',
    body: () => ({ dmText: 'Hello: {link}' }),
  },
  'POST /api/v1/projects/{projectId}/kit/me/release-post': {
    access: 'joining',
    body: () => ({ url: 'https://example.com/post' }),
  },
  'GET /api/v1/projects/{projectId}/kit/release': { access: 'joining' },
  'GET /api/v1/projects/{projectId}/review-policy': { access: 'member' },
  'PATCH /api/v1/projects/{projectId}/review-policy': {
    access: 'owner',
    body: () => ({ requiredOwnerApprovals: 1 }),
  },
  'GET /api/v1/projects/{projectId}/submissions': { access: 'member' },
  'POST /api/v1/projects/{projectId}/submissions': {
    access: 'member',
    body: (ids) => ({ taskId: ids.reviewTaskId, links: ['https://example.com/cut'] }),
  },
  'GET /api/v1/projects/{projectId}/submissions/{submissionId}': { access: 'member' },
  'POST /api/v1/projects/{projectId}/submissions/{submissionId}/revisions': {
    access: 'member',
    body: () => ({ links: ['https://example.com/cut-2'] }),
  },
  'POST /api/v1/projects/{projectId}/submissions/{submissionId}/withdraw': { access: 'member' },
  // Ada, the only owner, approves her own work, as the default review policy allows (#34).
  'POST /api/v1/projects/{projectId}/submissions/{submissionId}/reviews': {
    access: 'owner',
    body: () => ({ revision: 1, decision: 'approve' }),
  },
  'GET /api/v1/projects/{projectId}/submissions/{submissionId}/reviews': { access: 'member' },
  // Checks (#35). Each caller acts on work they handed in: a submitter asks for Claude Code
  // reviews of it, and escalates it (409 `nothing_to_escalate` here, past the permission check).
  'GET /api/v1/projects/{projectId}/submissions/{submissionId}/findings': { access: 'member' },
  'POST /api/v1/projects/{projectId}/submissions/{submissionId}/escalate': { access: 'member' },
  'POST /api/v1/projects/{projectId}/submissions/{submissionId}/review-requests': {
    access: 'member',
  },
  'GET /api/v1/projects/{projectId}/submissions/{submissionId}/agent-reviews': {
    access: 'member',
  },
  'GET /api/v1/projects/{projectId}/deliverables': { access: 'member' },
  'GET /api/v1/me/notifications': { access: 'signed-in' },
  'GET /api/v1/me/notifications/unread-count': { access: 'signed-in' },
  'POST /api/v1/me/notifications/{notificationId}/read': { access: 'signed-in' },
  'POST /api/v1/me/notifications/read-all': { access: 'signed-in' },
  'GET /api/v1/me/notification-preferences': { access: 'signed-in' },
  'PUT /api/v1/me/notification-preferences': {
    access: 'signed-in',
    body: () => ({ items: [{ type: 'mentioned', inApp: true, email: false }] }),
  },
  'POST /api/v1/me/tokens': { access: 'signed-in', body: () => ({ name: 'Matrix token' }) },
  'GET /api/v1/me/tokens': { access: 'signed-in' },
  'DELETE /api/v1/me/tokens/{tokenId}': { access: 'signed-in' },
  'POST /api/v1/me/claude-code/connect': { access: 'signed-in' },
  'GET /api/v1/me/payout-account': { access: 'signed-in' },
  'POST /api/v1/me/payout-account': { access: 'signed-in', body: () => ({ country: 'CA' }) },
  'POST /api/v1/me/payout-account/onboarding-link': { access: 'signed-in' },
  'POST /api/v1/me/payout-account/dashboard-link': { access: 'signed-in' },
  'POST /api/v1/me/payout-account/refresh': { access: 'signed-in' },
  'GET /api/v1/me/payout-account/balance': { access: 'signed-in' },
  'GET /api/v1/projects/{projectId}/campaign': { access: 'member' },
  'POST /api/v1/projects/{projectId}/campaign': { access: 'owner', body: () => CAMPAIGN },
  'PUT /api/v1/projects/{projectId}/campaign': { access: 'owner', body: () => CAMPAIGN },
  'POST /api/v1/projects/{projectId}/campaign/launch': { access: 'owner' },
  'POST /api/v1/projects/{projectId}/campaign/cancel': { access: 'owner' },
  'GET /api/v1/projects/{projectId}/cancel-request': { access: 'member' },
  'POST /api/v1/projects/{projectId}/cancel-request': {
    access: 'owner',
    body: () => ({ reason: 'We stopped.' }),
  },
  'POST /api/v1/projects/{projectId}/cancel-request/approve': {
    access: 'member',
    body: (ids) => ({ requestId: ids.cancelRequestId }),
  },
  'POST /api/v1/projects/{projectId}/cancel-request/decline': {
    access: 'member',
    body: (ids) => ({ requestId: ids.cancelRequestId }),
  },
  // Only whoever asked withdraws: Ada, an owner, here.
  'POST /api/v1/projects/{projectId}/cancel-request/withdraw': {
    access: 'owner',
    body: (ids) => ({ requestId: ids.cancelRequestId }),
  },
  'GET /api/v1/projects/{projectId}/costs': { access: 'member' },
  'GET /api/v1/projects/{projectId}/costs/{costId}': { access: 'member' },
  'POST /api/v1/projects/{projectId}/costs': {
    access: 'member',
    body: (ids) => ({
      taskId: ids.ownTaskId,
      purpose: 'Studio rental',
      totalCents: 10_000,
      deadline: '2027-01-15T18:00:00Z',
      shares: [{ userId: PARAMETER, amountCents: 10_000 }],
    }),
  },
  'POST /api/v1/projects/{projectId}/costs/{costId}/counter': {
    access: 'member',
    body: () => ({ basedOnVersion: 1, purpose: 'Stage' }),
  },
  'POST /api/v1/projects/{projectId}/costs/{costId}/approve': {
    access: 'member',
    body: () => ({ version: 1 }),
  },
  'POST /api/v1/projects/{projectId}/costs/{costId}/decline': {
    access: 'member',
    body: () => ({ version: 1, reason: 'Too much.' }),
  },
  // Only whoever proposed it or an owner cancels: Ada, an owner, proposed it here.
  'POST /api/v1/projects/{projectId}/costs/{costId}/cancel': {
    access: 'owner',
    body: () => ({ reason: 'Not needed.' }),
  },
  // Only its buyer shows a receipt (#44): Ada buys it here. It isn't released, so she is told so.
  'POST /api/v1/projects/{projectId}/costs/{costId}/receipt': {
    access: 'owner',
    ledger: true,
    refusable: true,
    body: (ids) => ({ assetId: ids.assetId, spentCents: 5_000, note: 'Paid at the door.' }),
  },
  'GET /api/v1/projects/{projectId}/costs/{costId}/history': { access: 'member' },
  // Troupe proposed a payout, which waits for everyone's approval (#40). Before the project is
  // done each answers 409 `project_not_done`. Once it is, an owner can't propose another while this
  // one waits, and its statement, worked out before the backer paid, is restated as it's approved.
  'GET /api/v1/projects/{projectId}/payouts': { access: 'member' },
  'GET /api/v1/projects/{projectId}/payouts/{payoutId}': { access: 'member' },
  'POST /api/v1/projects/{projectId}/payouts': {
    access: 'owner',
    ledger: true,
    refusable: true,
    body: () => ({}),
  },
  'POST /api/v1/projects/{projectId}/payouts/{payoutId}/approve': {
    access: 'member',
    ledger: true,
    refusable: true,
    body: () => ({ statementVersion: 1 }),
  },
  'POST /api/v1/projects/{projectId}/payouts/{payoutId}/decline': {
    access: 'member',
    ledger: true,
    body: () => ({ statementVersion: 1, comment: 'The poster sale is missing.' }),
  },
  // Offers (#38) are written before the project is done and after, to sell what it made. Putting
  // one on sale takes a done project (409 `project_not_done` before), whose agreement lists a
  // source paid through Troupe.
  'GET /api/v1/projects/{projectId}/offers': { access: 'member' },
  'POST /api/v1/projects/{projectId}/offers': {
    access: 'owner',
    ledger: true,
    body: () => ({ title: 'The editing course', priceCents: 4_900 }),
  },
  'GET /api/v1/projects/{projectId}/offers/{offerId}': { access: 'member' },
  'PATCH /api/v1/projects/{projectId}/offers/{offerId}': {
    access: 'owner',
    ledger: true,
    body: () => ({ priceCents: 5_900 }),
  },
  'POST /api/v1/projects/{projectId}/offers/{offerId}/activate': {
    access: 'owner',
    ledger: true,
    refusable: true,
  },
  'POST /api/v1/projects/{projectId}/offers/{offerId}/archive': { access: 'owner', ledger: true },
  // Settle-ups (#100) go on once the project is done: settled-up income keeps coming in. Only a
  // source's receiver declares, so this body names a source the terms don't settle up, which
  // everyone allowed past the permission check is told with a 422. Only its declarer pays one in or
  // cancels it: Ada, here.
  'GET /api/v1/projects/{projectId}/settle-ups': { access: 'member' },
  'GET /api/v1/projects/{projectId}/settle-ups/{settleUpId}': { access: 'member' },
  'POST /api/v1/projects/{projectId}/settle-ups': {
    access: 'member',
    ledger: true,
    body: () => ({ sourceKey: 'not-settled-up', month: '2026-01', amountCents: 0 }),
  },
  'POST /api/v1/projects/{projectId}/settle-ups/{settleUpId}/pay': {
    access: 'owner',
    ledger: true,
  },
  'POST /api/v1/projects/{projectId}/settle-ups/{settleUpId}/cancel': {
    access: 'owner',
    ledger: true,
  },
  'POST /api/v1/public/pages/{token}/checkout': {
    access: 'public',
    body: () => ({ offerId: PARAMETER }),
    limits: ['page', 'purchase'],
  },
  'GET /api/v1/me/transfers': { access: 'signed-in' },
  'GET /api/v1/me/earnings': { access: 'signed-in' },
  'GET /api/v1/me/contributions': { access: 'signed-in' },
  'POST /api/v1/me/contributions/{contributionId}/checkout': { access: 'signed-in' },
  'POST /api/v1/public/pages/{token}/pledges': {
    access: 'public',
    body: () => ({ email: 'backer@example.com', amountCents: 2_500 }),
    limits: ['page', 'pledge'],
  },
  'POST /api/v1/public/pledges/preview': {
    access: 'public',
    body: () => ({ token: TOKEN }),
    limits: ['page'],
  },
  'POST /api/v1/public/pledges/cancel': {
    access: 'public',
    body: () => ({ token: TOKEN }),
    limits: ['page'],
  },
  'POST /api/v1/public/pledges/pay': {
    access: 'public',
    body: () => ({ token: TOKEN }),
    limits: ['page', 'pledge'],
  },
};

const METHODS = ['get', 'put', 'post', 'patch', 'delete'] as const;
/** A well-formed value for every other path parameter: real ids are UUIDs. */
const PARAMETER = '00000000-0000-7000-8000-00000000abcd';
/** The smallest file each caller uploads: a PNG's signature, then nothing much. */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
/** A well-formed invitation token that matches no invitation. */
const TOKEN = 'matrix-token-that-matches-nothing-0000000000';
/** The campaign Ada drafts (#97), at version 1: sending it again changes nothing. */
const CAMPAIGN = { goalCents: 100_000, deadline: '2026-03-01T18:00:00.000Z', rewards: [] };

interface Operation {
  readonly method: (typeof METHODS)[number];
  readonly path: string;
  /** The document says `security: []`. */
  readonly public: boolean;
  /** The statuses the document lists. */
  readonly statuses: readonly string[];
}

function operations(): Operation[] {
  const { app } = createTestApp();
  const document = openApiDocument(app);
  return Object.entries(document.paths ?? {}).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const operation = item[method];
      if (operation === undefined) return [];
      return [
        {
          method,
          path,
          public: Array.isArray(operation.security) && operation.security.length === 0,
          statuses: Object.keys(operation.responses ?? {}),
        },
      ];
    }),
  );
}

const label = (operation: Operation) => `${operation.method.toUpperCase()} ${operation.path}`;

function expectationOf(operation: Operation): Expectation {
  const expectation = EXPECTATIONS[label(operation)];
  if (expectation === undefined) throw new Error(`${label(operation)} is not in the matrix.`);
  return expectation;
}

function request(
  operation: Operation,
  headers: Record<string, string> = {},
  ids: Ids = {
    projectId: PARAMETER,
    memberId: PARAMETER,
    invitationId: PARAMETER,
    taskId: PARAMETER,
    itemId: PARAMETER,
    channelId: PARAMETER,
    messageId: PARAMETER,
    assetId: PARAMETER,
    proposalId: PARAMETER,
    roleId: PARAMETER,
    applicationId: PARAMETER,
    fileId: PARAMETER,
    reviewTaskId: PARAMETER,
    submissionId: PARAMETER,
    incomeId: PARAMETER,
    cancelRequestId: PARAMETER,
    ownTaskId: PARAMETER,
    costId: PARAMETER,
    payoutId: PARAMETER,
    offerId: PARAMETER,
    settleUpId: PARAMETER,
  },
): Request {
  const path = operation.path
    .replace('{projectId}', ids.projectId)
    .replace('{memberId}', ids.memberId)
    .replace('{invitationId}', ids.invitationId)
    .replace('{taskId}', ids.taskId)
    .replace('{itemId}', ids.itemId)
    .replace('{channelId}', ids.channelId)
    .replace('{messageId}', ids.messageId)
    .replace('{assetId}', ids.assetId)
    .replace('{proposalId}', ids.proposalId)
    .replace('{roleId}', ids.roleId)
    .replace('{applicationId}', ids.applicationId)
    .replace('{fileId}', ids.fileId)
    .replace('{submissionId}', ids.submissionId)
    .replace('{incomeId}', ids.incomeId)
    .replace('{costId}', ids.costId)
    .replace('{payoutId}', ids.payoutId)
    .replace('{offerId}', ids.offerId)
    .replace('{settleUpId}', ids.settleUpId)
    .replace('{version}', '1')
    .replace(/\{[^}]+\}/g, PARAMETER);
  const writes = operation.method !== 'get' && operation.method !== 'delete';
  const expectation = EXPECTATIONS[label(operation)];
  const body = expectation?.body?.(ids) ?? {};
  const query = new URLSearchParams(expectation?.query ?? {}).toString();
  return new Request(`http://troupe.test${path}${query === '' ? '' : `?${query}`}`, {
    method: operation.method.toUpperCase(),
    headers: {
      ...headers,
      'If-Match': '"1"',
      ...(writes ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(writes ? { body: JSON.stringify(body) } : {}),
  });
}

/** A rate limit store that remembers which limits each request counted against. */
class CountingStore implements RateLimitStore {
  readonly #store = new MemoryRateLimitStore();
  readonly counted = new Set<string>();

  hit(key: string, windowMs: number, now: Date): Promise<RateLimitHit> {
    this.counted.add(key.slice(0, key.indexOf(':')));
    return this.#store.hit(key, windowMs, now);
  }

  purgeExpired(now: Date): Promise<number> {
    return this.#store.purgeExpired(now);
  }
}

const all = operations();
const signedIn = all.filter((operation) => !operation.public);
const projectScoped = all.filter((operation) => {
  const { access } = EXPECTATIONS[label(operation)] ?? { access: 'public' };
  return IN_PROJECT.includes(access);
});

describe('route permissions', () => {
  it('has an expectation for every operation, and an operation for every expectation', () => {
    expect(Object.keys(EXPECTATIONS).sort()).toEqual(all.map(label).sort());
    expect(projectScoped.map(label)).toContain('GET /api/v1/projects/{projectId}');
  });

  it.each(all.map((operation) => [label(operation), operation] as const))(
    '%s is documented as public exactly when the matrix and the server say so',
    (_label, operation) => {
      const { access } = expectationOf(operation);
      expect(operation.public).toBe(access === 'public');
      // Sign-in is enforced on /api/v1, outside its public paths; health checks and the
      // development routes live elsewhere.
      const open = !operation.path.startsWith('/api/v1/') || isPublicApiPath(operation.path);
      expect(operation.public).toBe(open);
      // Project routes live under the project, and only they need a role in one.
      const underProject = operation.path.startsWith('/api/v1/projects/{projectId}');
      expect(underProject).toBe(IN_PROJECT.includes(access));
      // A route that refuses anyone in the project below its role says so.
      if (access === 'member' || access === 'owner') expect(operation.statuses).toContain('403');
    },
  );

  it.each(all.map((operation) => [label(operation), operation] as const))(
    '%s counts against exactly the rate limits the matrix names',
    async (_label, operation) => {
      const limits = new CountingStore();
      const { app } = createTestApp({ rateLimitStore: limits });
      const { access, limits: extra = [] } = expectationOf(operation);

      await app.request(request(operation, access === 'public' ? {} : signedInAs('ada')));

      // Every address is limited across /api; health checks are cheap, and live outside it.
      const everywhere = operation.path.startsWith('/api/') ? ['global'] : [];
      expect([...limits.counted].sort()).toEqual([...everywhere, ...extra].sort());
    },
  );

  it.each(signedIn.map((operation) => [label(operation), operation] as const))(
    '%s refuses a signed-out request, and lets a signed-in one past sign-in',
    async (_label, operation) => {
      const { app } = createTestApp();

      const signedOut = await app.request(request(operation));
      expect(signedOut.status).toBe(401);
      expect(signedOut.headers.get('www-authenticate')).toBe('Bearer realm="troupe"');

      const withUser = await app.request(request(operation, signedInAs('ada')));
      expect(withUser.status).not.toBe(401);
    },
  );

  it.each(projectScoped.map((operation) => [label(operation), operation] as const))(
    '%s is a 404 to a stranger, a 403 to anyone in the project below its role, and open to its role',
    async (_label, operation) => {
      const { access } = expectationOf(operation);
      const { send } = await matrixProject(operation);

      const asStranger = await send('linus');
      expect(asStranger.status).toBe(404);
      expect(((await asStranger.json()) as Problem).code).toBe('project_not_found');

      // Someone still joining reads the project, its roles, members and terms, and answers the
      // terms; the plan and the work wait for an agreement that names them (#94).
      const asJoining = await send('alan');
      if (access === 'joining') {
        expect([400, 401, 403, 404]).not.toContain(asJoining.status);
      } else {
        expect(asJoining.status).toBe(403);
        expect(((await asJoining.json()) as Problem).code).toBe('not_allowed');
      }

      const asMember = await send('grace');
      if (access === 'owner') {
        expect(asMember.status).toBe(403);
        expect(((await asMember.json()) as Problem).code).toBe('not_allowed');
      } else {
        expect([400, 401, 403, 404]).not.toContain(asMember.status);
      }

      const asOwner = await send('ada');
      expect([400, 401, 403, 404]).not.toContain(asOwner.status);
    },
  );

  it.each(projectScoped.map((operation) => [label(operation), operation] as const))(
    '%s still reads a done project, or refuses to change it with a 409',
    async (_label, operation) => {
      const { send, call } = await matrixProject(operation);
      for (const step of ['activate', 'complete']) {
        expect((await call('ada', 'POST', step)).status).toBe(200);
      }

      // The owner may do everything in a project that is not done.
      const response = await send('ada');
      const { readsWhenDone, ledger, refusable } = expectationOf(operation);
      if (
        operation.method === 'get' ||
        readsWhenDone === true ||
        (ledger === true && refusable !== true)
      ) {
        expect([400, 401, 403, 404, 409]).not.toContain(response.status);
      } else if (expectationOf(operation).privacy === true || refusable === true) {
        expect([400, 401, 403, 404]).not.toContain(response.status);
        expect(((await response.json()) as Partial<Problem>).code).not.toBe('project_done');
      } else {
        expect(response.status).toBe(409);
        expect(((await response.json()) as Problem).code).toBe('project_done');
      }
    },
  );
});

/**
 * Ada owns a forming project. Alan was accepted after the agreement, so he is still joining, and
 * uses the ids Linus does. Grace is in it as a member (and the member in member routes), has
 * suggested inviting someone by email, proposed terms (version 1) that Ada accepted, so they have
 * agreement 1, and created an ops task with a checklist item for each caller. Ada and Grace each
 * wrote a message in the project's channel and uploaded a file (Grace's also stand for Linus's),
 * Grace's Claude Code proposed a task for each caller, and Ada opened a role and the project's
 * page, through which Margaret applied for the role with a file. Ada and Grace each have a task to
 * hand in, and handed in the work of another (Grace's also stand for Linus's). A backer paid into
 * the project through Stripe, Ada drafted its campaign, and asked to cancel the project (#99),
 * which completing it lapses. Ada proposed a cost, for a task of hers, that she and Grace share
 * (#42), which completing it lapses too. Troupe proposed the project's first payout (#40), which
 * waits for everyone's approval, and Ada wrote a draft offer to sell once it's done (#38). The
 * terms say a brand deal lands with Ada, who declared what it brought in this month (#100). Linus
 * is not in it.
 */
async function matrixProject(operation: Operation) {
  const { app, projects, clock } = createTestApp();
  const created = await app.request('/api/v1/projects', {
    method: 'POST',
    headers: { ...signedInAs('ada'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Matrix', description: 'A project to apply to.' }),
  });
  const { id: projectId } = (await created.json()) as { id: string };
  const call = (name: string, method: string, path: string, body?: unknown) =>
    app.request(`/api/v1/projects/${projectId}/${path}`, {
      method,
      headers: {
        ...signedInAs(name),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const idOf = async (name: string) =>
    (
      (await (await app.request('/api/v1/me', { headers: signedInAs(name) })).json()) as {
        id: string;
      }
    ).id;
  const [ada, grace, alan] = [await idOf('ada'), await idOf('grace'), await idOf('alan')];
  const { id: memberId } = await addMember(projects, projectId, grace);
  const suggested = await call('grace', 'POST', 'invitations', { email: 'invitee@example.com' });
  expect(suggested.status).toBe(201);
  const { id: invitationId } = (await suggested.json()) as { id: string };
  const proposed = await call('grace', 'POST', 'terms/proposals', {
    deliverables: [],
    split: [
      { userId: ada, bps: 5_000 },
      { userId: grace, bps: 5_000 },
    ],
    sources: [
      { key: 'own_channels', label: "Each member's own channels", kind: 'kept' },
      { label: 'The brand deal', kind: 'settled_up', receiverId: ada },
    ],
  });
  expect(proposed.status).toBe(201);
  expect((await call('ada', 'POST', 'terms/proposals/1/accept')).status).toBe(200);
  await addMember(projects, projectId, alan, 'joining');
  const taskIds = new Map<string, { taskId: string; itemId: string }>();
  for (const name of ['linus', 'grace', 'ada']) {
    const task = await call('grace', 'POST', 'tasks', { title: `For ${name}`, kind: 'ops' });
    expect(task.status).toBe(201);
    const { id: taskId } = (await task.json()) as { id: string };
    const item = await call('grace', 'POST', `tasks/${taskId}/checklist`, { text: 'First step' });
    expect(item.status).toBe(201);
    taskIds.set(name, { taskId, itemId: ((await item.json()) as { id: string }).id });
  }
  const channels = await call('ada', 'GET', 'channels');
  expect(channels.status).toBe(200);
  const [general] = ((await channels.json()) as { items: { id: string }[] }).items;
  const messageIds = new Map<string, string>();
  for (const [name, author] of [
    ['linus', 'grace'],
    ['grace', 'grace'],
    ['ada', 'ada'],
  ] as const) {
    const posted = await call(author, 'POST', `channels/${general!.id}/messages`, {
      body: `For ${name}`,
    });
    expect(posted.status).toBe(201);
    messageIds.set(name, ((await posted.json()) as { id: string }).id);
  }
  const assetIds = new Map<string, string>();
  for (const [name, author] of [
    ['linus', 'grace'],
    ['grace', 'grace'],
    ['ada', 'ada'],
  ] as const) {
    const requested = await call(author, 'POST', 'assets/uploads', {
      filename: `For ${name}.png`,
      size: PNG.length,
    });
    expect(requested.status).toBe(201);
    const { asset, upload } = (await requested.json()) as {
      asset: { id: string };
      upload: { url: string; headers: Record<string, string> };
    };
    const sent = await app.request(new URL(upload.url).pathname, {
      method: 'PUT',
      headers: { ...upload.headers, 'Content-Length': String(PNG.length) },
      body: PNG,
    });
    expect(sent.status).toBe(204);
    expect((await call(author, 'POST', `assets/${asset.id}/complete`)).status).toBe(200);
    assetIds.set(name, asset.id);
  }
  const names = ['linus', 'grace', 'ada'];
  const fromChat = await projects.taskProposals.propose(
    { userId: grace, via: 'claude_code' },
    projectId,
    names.map((name) => ({ title: `Proposed for ${name}` })),
  );
  const proposalIds = new Map(names.map((name, index) => [name, fromChat[index]!.proposal.id]));
  const opened = await call('ada', 'POST', 'roles', { title: 'Editor', pay: { kind: 'credit' } });
  expect(opened.status).toBe(201);
  const { id: roleId } = (await opened.json()) as { id: string };
  const { applicationId, fileId } = await applyTo(app, await call('ada', 'POST', 'page/open'), {
    roleId,
  });
  // Each caller's task to hand in, and work they handed in on another (#33). Grace's stand for
  // Linus's.
  const reviewIds = new Map<string, { reviewTaskId: string; submissionId: string }>();
  for (const [name, assigneeId] of [
    ['linus', grace],
    ['grace', grace],
    ['ada', ada],
  ] as const) {
    const taskFor = async (title: string) => {
      const task = await call('ada', 'POST', 'tasks', { title, assigneeId, requiresReview: true });
      expect(task.status).toBe(201);
      return ((await task.json()) as { id: string }).id;
    };
    const reviewTaskId = await taskFor(`To hand in for ${name}`);
    const { submission } = await projects.submissions.submit(
      { userId: assigneeId, via: 'web' },
      projectId,
      await taskFor(`Handed in for ${name}`),
      { links: ['https://example.com/cut'] },
    );
    reviewIds.set(name, { reviewTaskId, submissionId: submission.id });
  }
  // A backer's payment into the project, recorded from Stripe (#39).
  const paid = projects.payments!.pay({
    amountCents: 2_500,
    metadata: paymentMetadata({
      projectId,
      kind: 'sale',
      sourceKey: 'own_channels',
      originId: null,
      refCode: null,
    }),
  });
  const recorded = await projects.ledger.recordPayment(paid.id);
  if (recorded.kind === 'skipped') throw new Error(`The payment was skipped: ${recorded.reason}`);
  const incomeId = recorded.income.id;
  expect((await call('ada', 'POST', 'campaign', CAMPAIGN)).status).toBe(201);
  const { id: cancelRequestId } = await openCancelRequest(projects, projectId, ada);
  // A task each caller created, to propose a cost for (#42): Grace created each caller's ops task,
  // Ada the review tasks. And Ada's open cost, for her task, which she and Grace share.
  const ownTaskIds = new Map([
    ['linus', taskIds.get('linus')!.taskId],
    ['grace', taskIds.get('grace')!.taskId],
    ['ada', reviewIds.get('ada')!.reviewTaskId],
  ]);
  const { id: costId } = await openCost(projects, projectId, {
    proposedBy: ada,
    taskId: ownTaskIds.get('ada')!,
    memberIds: [ada, grace],
  });
  const payoutId = '00000000-0000-7000-8000-00000000a0a0';
  await projects.unitOfWork.run(() =>
    projects.payoutRepository.insert(
      newPayout({
        id: payoutId,
        projectId,
        number: 1,
        statement: { currency: 'usd', heldCents: 0, income: [], lines: [], payees: [] },
        proposedBy: null,
        now: clock.now(),
      }),
    ),
  );
  const drafted = await call('ada', 'POST', 'offers', { title: 'The cut', priceCents: 2_900 });
  expect(drafted.status).toBe(201);
  const { id: offerId } = (await drafted.json()) as { id: string };
  const deal = (await projects.agreementRepository.current(projectId))!.sources.find(
    ({ kind }) => kind === 'settled_up',
  )!;
  const declared = await call('ada', 'POST', 'settle-ups', {
    sourceKey: deal.key,
    month: clock.now().toISOString().slice(0, 7),
    amountCents: 25_000,
  });
  expect(declared.status).toBe(201);
  const { id: settleUpId } = (await declared.json()) as { id: string };
  const send = (name: string) => {
    const owner = name === 'alan' ? 'linus' : name;
    return app.request(
      request(operation, signedInAs(name), {
        projectId,
        memberId,
        invitationId,
        ...taskIds.get(owner)!,
        channelId: general!.id,
        messageId: messageIds.get(owner)!,
        assetId: assetIds.get(owner)!,
        proposalId: proposalIds.get(owner)!,
        roleId,
        applicationId,
        fileId,
        ...reviewIds.get(owner)!,
        incomeId,
        cancelRequestId,
        ownTaskId: ownTaskIds.get(owner)!,
        costId,
        payoutId,
        offerId,
        settleUpId,
      }),
    );
  };
  return { send, call };
}

/** Margaret, who is in no project, applies for the role through the page with a file of hers. */
async function applyTo(
  app: ReturnType<typeof createTestApp>['app'],
  opened: Response,
  { roleId }: { roleId: string },
): Promise<{ applicationId: string; fileId: string }> {
  expect(opened.status).toBe(200);
  const { url } = (await opened.json()) as { url: string };
  const page = `/api/v1/pages/${url.slice(url.lastIndexOf('/') + 1)}`;
  const post = (path: string, body?: unknown) =>
    app.request(`${page}/${path}`, {
      method: 'POST',
      headers: {
        ...signedInAs('margaret'),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const requested = await post('uploads', { filename: 'Reel.png', size: PNG.length });
  expect(requested.status).toBe(201);
  const { asset, upload } = (await requested.json()) as {
    asset: { id: string };
    upload: { url: string; headers: Record<string, string> };
  };
  const sent = await app.request(new URL(upload.url).pathname, {
    method: 'PUT',
    headers: { ...upload.headers, 'Content-Length': String(PNG.length) },
    body: PNG,
  });
  expect(sent.status).toBe(204);
  expect((await post(`uploads/${asset.id}/complete`)).status).toBe(200);
  const applied = await post('applications', {
    roleId,
    videoUrl: 'https://www.youtube.com/watch?v=matrix',
    assetIds: [asset.id],
  });
  expect(applied.status).toBe(201);
  return { applicationId: ((await applied.json()) as { id: string }).id, fileId: asset.id };
}
