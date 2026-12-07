import { randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EmailRejected, type OutgoingEmail } from '../ports/email.js';
import { RESEND_API_URL, ResendEmailSender } from './resend-email.js';

interface Received {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: unknown;
}

type Reply = { status: number; body?: unknown; raw?: string } | 'hang';

/** A stand-in for Resend's API that records requests and answers with `reply`. */
function fakeResend() {
  const received: Received[] = [];
  let reply: Reply = { status: 200, body: { id: 'message-1' } };
  const server: Server = createServer((request, response) => {
    let data = '';
    request.on('data', (chunk: Buffer) => {
      data += chunk.toString('utf8');
    });
    request.on('end', () => {
      received.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: JSON.parse(data) as unknown,
      });
      if (reply === 'hang') return;
      response.writeHead(reply.status, { 'Content-Type': 'application/json' });
      response.end(reply.raw ?? JSON.stringify(reply.body ?? {}));
    });
  });
  return {
    received,
    answer(next: Reply) {
      reply = next;
    },
    async start(): Promise<string> {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    },
    stop(): Promise<void> {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const email: OutgoingEmail = {
  to: 'ada@example.com',
  subject: 'You are invited',
  text: 'Join the project.',
  html: '<p>Join the project.</p>',
  idempotencyKey: '00000000-0000-7000-8000-000000000001',
};

describe('ResendEmailSender', () => {
  let resend: ReturnType<typeof fakeResend>;
  let sender: ResendEmailSender;
  // Generated, so no key-shaped literal sits in the repository.
  const apiKey = `re_${randomUUID().replaceAll('-', '')}`;

  beforeEach(async () => {
    resend = fakeResend();
    const baseUrl = await resend.start();
    sender = new ResendEmailSender({
      apiKey,
      from: 'Troupe <hello@troupe.example>',
      baseUrl,
      timeoutMs: 200,
    });
  });

  afterEach(async () => {
    await resend.stop();
  });

  it('posts the email with the API key and the idempotency key, and returns the message id', async () => {
    expect(sender.name).toBe('resend');
    expect(await sender.send(email)).toEqual({ providerMessageId: 'message-1' });
    expect(resend.received).toEqual([
      {
        method: 'POST',
        url: '/emails',
        headers: expect.objectContaining({
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'idempotency-key': email.idempotencyKey,
        }) as IncomingHttpHeaders,
        body: {
          from: 'Troupe <hello@troupe.example>',
          to: ['ada@example.com'],
          subject: 'You are invited',
          text: 'Join the project.',
          html: '<p>Join the project.</p>',
        },
      },
    ]);
  });

  it('rejects for good what Resend refuses, without quoting its message', async () => {
    resend.answer({
      status: 422,
      body: { statusCode: 422, name: 'validation_error', message: 'Invalid `to`: ada@example.com' },
    });
    const error = await sender.send(email).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EmailRejected);
    expect((error as Error).message).toBe('Resend refused the email (422 validation_error)');

    resend.answer({ status: 403, raw: 'not json' });
    await expect(sender.send(email)).rejects.toThrow(
      new EmailRejected('Resend refused the email (403 unknown_error)'),
    );
  });

  it.each([
    [408, 'request_timeout'],
    [409, 'concurrent_idempotent_requests'],
    [429, 'rate_limit_exceeded'],
    [500, 'internal_server_error'],
    [503, 'Not A Safe Name'],
  ])('fails in a way worth retrying on %i', async (status, name) => {
    resend.answer({ status, body: { name } });
    const error = await sender.send(email).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(EmailRejected);
    const shown = /^[a-z_]+$/.test(name) ? name : 'unknown_error';
    expect((error as Error).message).toBe(`Resend could not take the email (${status} ${shown})`);
  });

  it('treats a success without a message id as worth retrying', async () => {
    resend.answer({ status: 200, body: { nothing: true } });
    await expect(sender.send(email)).rejects.toThrow('Resend answered 200 without a message id.');
  });

  it('fails in a way worth retrying when Resend is slow or unreachable', async () => {
    resend.answer('hang');
    await expect(sender.send(email)).rejects.toThrow(/^Resend could not be reached: .*timeout/);

    await resend.stop();
    const error = await sender.send(email).catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(EmailRejected);
    expect((error as Error).message).toMatch(/^Resend could not be reached: fetch failed \(/);
  });

  it('defaults to the Resend API', () => {
    expect(RESEND_API_URL).toBe('https://api.resend.com');
    expect(new ResendEmailSender({ apiKey, from: 'Troupe <hello@troupe.example>' }).name).toBe(
      'resend',
    );
  });
});
