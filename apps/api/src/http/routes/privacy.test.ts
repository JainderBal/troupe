import { describe, expect, it } from 'vitest';
import { registerJobs } from '../../jobs/definition.js';
import { buildDataExportJob } from '../../jobs/privacy.js';
import { createTestApp } from '../../testing/http.js';
import { signedInAs } from '../../testing/identity.js';
import { stubJobServices } from '../../testing/jobs.js';
import type { Problem } from '../problem.js';

interface ExportJson {
  readonly id: string;
  readonly state: string;
  readonly bytes: number | null;
  readonly readyAt: string | null;
  readonly expiresAt: string | null;
}

async function setup(options: Parameters<typeof createTestApp>[0] = {}) {
  const testApp = createTestApp(options);
  const { app, projects, clock } = testApp;
  clock.set('2027-03-01T15:00:00.000Z');
  await registerJobs(
    projects.privacyJobs,
    [buildDataExportJob],
    stubJobServices({ dataExports: projects.dataExports }),
  );
  const send = (method: string, path: string, init: RequestInit = {}) =>
    app.request(path, { method, ...init });
  const asAda = (method: string, path: string, init: RequestInit = {}) =>
    send(method, path, { ...init, headers: { ...signedInAs('ada'), ...init.headers } });
  const json = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers },
  });
  return { ...testApp, send, asAda, json };
}

const problemOf = async (response: Response) => (await response.json()) as Problem;

describe('privacy routes (#58)', () => {
  describe('data exports', () => {
    it('asks for an export, lists it, and downloads it once it is made', async () => {
      const { asAda, projects } = await setup();

      const asked = await asAda('POST', '/api/v1/me/data-exports');
      expect(asked.status).toBe(202);
      const pending = (await asked.json()) as ExportJson;
      expect(pending).toMatchObject({ state: 'pending', bytes: null, readyAt: null });

      const early = await asAda('GET', `/api/v1/me/data-exports/${pending.id}/download`);
      expect(early.status).toBe(409);
      expect((await problemOf(early)).code).toBe('data_export_not_ready');
      const again = await asAda('POST', '/api/v1/me/data-exports');
      expect(again.status).toBe(409);
      expect((await problemOf(again)).code).toBe('data_export_in_progress');

      await projects.privacyJobs.drain();

      const listed = await asAda('GET', '/api/v1/me/data-exports');
      expect(listed.status).toBe(200);
      const { items } = (await listed.json()) as { items: ExportJson[] };
      expect(items).toEqual([
        {
          ...pending,
          state: 'ready',
          bytes: expect.any(Number) as number,
          readyAt: '2027-03-01T15:00:00.000Z',
          expiresAt: '2027-03-08T15:00:00.000Z',
        },
      ]);

      const download = await asAda('GET', `/api/v1/me/data-exports/${pending.id}/download`);
      expect(download.status).toBe(200);
      expect(download.headers.get('content-type')).toMatch(/^application\/json/);
      expect(download.headers.get('content-disposition')).toBe(
        'attachment; filename="troupe-data-2027-03-01.json"',
      );
      expect(download.headers.get('cache-control')).toBe('private, no-store');
      const text = await download.text();
      expect(Buffer.byteLength(text)).toBe(items[0]!.bytes);
      expect(JSON.parse(text)).toMatchObject({
        format: 'troupe-export/1',
        profile: { displayName: 'ada' },
      });
    });

    it("never through Claude Code, and never someone else's", async () => {
      const { asAda, send, identity, projects } = await setup();
      const pending = (await (await asAda('POST', '/api/v1/me/data-exports')).json()) as ExportJson;
      const result = await identity.identity.authenticate(new Headers(signedInAs('ada')));
      if (!result.ok) throw new Error('could not sign ada in');
      const { secret } = await projects.agentTokens.create(result.actor, { name: 'Laptop' });
      const bearer = { headers: { Authorization: `Bearer ${secret}` } };

      for (const [method, path] of [
        ['POST', '/api/v1/me/data-exports'],
        ['GET', '/api/v1/me/data-exports'],
        ['GET', `/api/v1/me/data-exports/${pending.id}/download`],
        ['DELETE', '/api/v1/me'],
      ] as const) {
        // Refused at sign-in, before the service's own check (403 `agent_not_allowed`).
        const response = await send(method, path, bearer);
        expect(response.status, `${method} ${path}`).toBe(401);
        expect((await problemOf(response)).code).toBe('agent_token_not_accepted');
      }

      const graces = await send('GET', `/api/v1/me/data-exports/${pending.id}/download`, {
        headers: signedInAs('grace'),
      });
      expect(graces.status).toBe(404);
      expect((await problemOf(graces)).code).toBe('data_export_not_found');
    });
  });

  describe('deleting the account', () => {
    it('deletes it at once, after which the session no longer works', async () => {
      const { asAda } = await setup();
      expect((await asAda('GET', '/api/v1/me')).status).toBe(200);

      const deleted = await asAda('DELETE', '/api/v1/me?deleteMessages=true');

      expect(deleted.status).toBe(204);
      expect(await deleted.text()).toBe('');
      const after = await asAda('GET', '/api/v1/me');
      expect(after.status).toBe(401);
      expect((await problemOf(after)).code).toBe('account_deleted');
    });

    it('refuses a choice about messages that is not one', async () => {
      const { asAda } = await setup();

      const response = await asAda('DELETE', '/api/v1/me?deleteMessages=maybe');

      expect(response.status).toBe(400);
      expect((await asAda('GET', '/api/v1/me')).status).toBe(200);
    });
  });

  describe('requests by email', () => {
    it('takes a request, emails the link, and runs it once, keeping no copy', async () => {
      const { send, json, projects } = await setup();
      await projects.mail.email.clearMailbox();

      const asked = await send(
        'POST',
        '/api/v1/public/privacy/requests',
        json({ email: 'backer@example.com', kind: 'export' }),
      );
      expect(asked.status).toBe(202);
      expect(await asked.text()).toBe('');
      const [mail] = await projects.mail.email.mailbox();
      const token = /#token=([\w-]+)/.exec(mail?.text ?? '')?.[1] ?? '';

      const key = { 'Idempotency-Key': 'confirm-1' };
      const confirmed = await send(
        'POST',
        '/api/v1/public/privacy/requests/confirm',
        json({ token }, key),
      );
      expect(confirmed.status).toBe(200);
      expect(confirmed.headers.get('cache-control')).toBe('no-store');
      expect(await confirmed.json()).toMatchObject({
        kind: 'export',
        archive: { email: 'backer@example.com', pledges: [], payments: [], invitations: [] },
      });

      // A retry is never answered with someone's data again, nor is the link used twice.
      const replayed = await send(
        'POST',
        '/api/v1/public/privacy/requests/confirm',
        json({ token }, key),
      );
      expect(replayed.status).toBe(409);
      expect((await problemOf(replayed)).code).toBe('idempotency_response_not_kept');
      const used = await send('POST', '/api/v1/public/privacy/requests/confirm', json({ token }));
      expect(used.status).toBe(404);
      expect((await problemOf(used)).code).toBe('privacy_request_not_found');
    });

    it('refuses an address that is not one, and a request it cannot confirm by email', async () => {
      const { send, json } = await setup();
      const bad = await send(
        'POST',
        '/api/v1/public/privacy/requests',
        json({ email: 'nobody', kind: 'erase' }),
      );
      expect(bad.status).toBe(422);
      expect((await problemOf(bad)).code).toBe('invalid_email_address');
      const unknownKind = await send(
        'POST',
        '/api/v1/public/privacy/requests',
        json({ email: 'backer@example.com', kind: 'delete' }),
      );
      expect(unknownKind.status).toBe(400);

      const quiet = await setup({ projects: { emailDisabled: true } });
      const unavailable = await quiet.send(
        'POST',
        '/api/v1/public/privacy/requests',
        quiet.json({ email: 'backer@example.com', kind: 'erase' }),
      );
      expect(unavailable.status).toBe(503);
      expect((await problemOf(unavailable)).code).toBe('privacy_requests_unavailable');
    });
  });
});
