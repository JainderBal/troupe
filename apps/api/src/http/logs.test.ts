import { describe, expect, it } from 'vitest';
import { registerJobs } from '../jobs/definition.js';
import { sendEmailJob } from '../jobs/email.js';
import { buildDataExportJob, deleteIdentityJob } from '../jobs/privacy.js';
import { signedInAs } from '../testing/identity.js';
import { stubJobServices } from '../testing/jobs.js';
import { MCP_ORIGIN } from '../testing/mcp.js';
import { publicScene } from '../testing/public-scene.js';

/** Anything shaped like an email address. */
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/;

describe('logs (#58)', () => {
  it('never hold an email address or a token, whatever Troupe did', async () => {
    const scene = await publicScene();
    const { app, anyone, logger, projects, secrets, pledgeToken, inviteToken, agentSecret } = scene;
    await registerJobs(
      projects.mail.jobs,
      [sendEmailJob],
      stubJobServices({ email: projects.mail.email }),
    );
    await registerJobs(
      projects.privacyJobs,
      [buildDataExportJob, deleteIdentityJob],
      stubJobServices({ dataExports: projects.dataExports, account: projects.account }),
    );
    const json = (body: unknown) => ({
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...signedInAs('ada') },
    });

    const statuses: number[] = [];
    const answered = async (pending: Response | Promise<Response>) => {
      const response = await pending;
      statuses.push(response.status);
      return response;
    };
    // Links people were sent, used and refused.
    await answered(anyone('POST', '/api/v1/public/invitations/preview', { token: inviteToken }));
    await answered(anyone('POST', '/api/v1/public/pledges/preview', { token: pledgeToken }));
    await answered(anyone('POST', '/api/v1/public/pledges/cancel', { token: pledgeToken }));
    await answered(anyone('POST', '/api/v1/public/pledges/preview', { token: 'y'.repeat(43) }));
    // A backer's request by email, confirmed.
    await answered(
      anyone('POST', '/api/v1/public/privacy/requests', {
        email: 'backer@example.com',
        kind: 'erase',
      }),
    );
    const [request] = await projects.mail.email.mailbox();
    const privacyToken = /#token=([\w-]+)/.exec(request?.text ?? '')?.[1] ?? '';
    expect(privacyToken).toHaveLength(43);
    await answered(
      anyone('POST', '/api/v1/public/privacy/requests/confirm', { token: privacyToken }),
    );
    // Someone's Claude Code at work.
    await answered(
      app.request(`${MCP_ORIGIN}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${agentSecret}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      }),
    );
    // An export made and downloaded, an account deleted, and every email sent.
    const asked = await answered(
      app.request('/api/v1/me/data-exports', { method: 'POST', ...json({}) }),
    );
    const { id } = (await asked.json()) as { id: string };
    await projects.privacyJobs.drain();
    await answered(
      app.request(`/api/v1/me/data-exports/${id}/download`, { headers: signedInAs('ada') }),
    );
    await answered(
      app.request('/api/v1/me?deleteMessages=true', {
        method: 'DELETE',
        headers: signedInAs('grace'),
      }),
    );
    await projects.privacyJobs.drain();
    expect(await projects.mail.jobs.drain()).toMatchObject({ failed: 0 });

    // Each did what it does, so there was something to log.
    expect(statuses).toEqual([200, 200, 200, 404, 202, 200, 200, 202, 200, 204]);
    const logged = JSON.stringify(logger.entries);
    expect(logger.entries.length).toBeGreaterThan(20);
    expect(logged).not.toMatch(EMAIL);
    for (const token of [
      pledgeToken,
      inviteToken,
      agentSecret,
      agentSecret.slice(4),
      privacyToken,
    ]) {
      expect(logged).not.toContain(token);
    }
    // The pattern would have caught the addresses Troupe holds.
    const addresses = [...secrets.filter((secret) => secret.includes('@')), 'backer@example.com'];
    expect(addresses).toHaveLength(3);
    for (const address of addresses) expect(address).toMatch(EMAIL);
  });
});
