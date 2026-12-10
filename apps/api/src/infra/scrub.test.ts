import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { scrubPath, scrubText } from './scrub.js';

const word = fc.stringMatching(/^[a-z]{1,12}$/);
const email = fc
  .tuple(fc.stringMatching(/^[a-z0-9._+-]{1,16}$/), word, fc.constantFrom('com', 'io', 'co.uk'))
  .map(([local, domain, tld]) => `${local}@${domain}.${tld}`);
/** Something around a value: text, punctuation, quotes. */
const around = fc.tuple(
  fc.constantFrom('', 'failed for ', '(', '"', 'to: ', 'error='),
  fc.constantFrom('', ' today', ')', '"', '.', ', retrying'),
);

describe('scrubText', () => {
  it('never lets an email address through, wherever it is', () => {
    fc.assert(
      fc.property(email, around, (address, [before, after]) => {
        const scrubbed = scrubText(`${before}${address}${after}`);
        expect(scrubbed).not.toContain(address);
        expect(scrubbed).not.toMatch(/@[a-z]+\./);
      }),
    );
    // Any address RFC 5322 allows, such as ones with `!`, `{` or `'` before the `@`.
    fc.assert(
      fc.property(fc.emailAddress(), around, (address, [before, after]) => {
        const local = address.slice(0, address.lastIndexOf('@'));
        const scrubbed = scrubText(`${before}${address}${after}`);
        expect(scrubbed).not.toContain(address);
        expect(scrubbed).not.toContain(`${local}@`);
      }),
      { numRuns: 1_000 },
    );
    // Addresses joined by a character an address can hold, as in a query string.
    fc.assert(
      fc.property(
        fc.emailAddress(),
        fc.constantFrom('&', '/', '=', '!', '|', "'", '?', '+'),
        fc.emailAddress(),
        (first, joint, second) => {
          const scrubbed = scrubText(`${first}${joint}${second}`);
          for (const address of [first, second]) {
            expect(scrubbed).not.toContain(address);
            expect(scrubbed).not.toContain(`${address.slice(0, address.lastIndexOf('@'))}@`);
          }
        },
      ),
      { numRuns: 1_000 },
    );
    expect(scrubText('to=ada@example.com&cc=bob@example.com')).toBe('[email][email]');
    expect(scrubText("no reply from o'brien@example.com today")).toBe(
      'no reply from [email] today',
    );
    expect(scrubText('bounced: ada@bücher.de, ådä@example.com')).toBe('bounced: [email], [email]');
  });

  it('never lets a known kind of key or token through', () => {
    const key = fc.oneof(
      fc.stringMatching(/^[A-Za-z0-9]{8,32}$/).map((body) => `sk_test_${body}`),
      fc.stringMatching(/^[A-Za-z0-9]{8,32}$/).map((body) => `rk_live_${body}`),
      fc.stringMatching(/^[A-Za-z0-9]{8,32}$/).map((body) => `whsec_${body}`),
      fc.stringMatching(/^[A-Za-z0-9_]{8,32}$/).map((body) => `re_${body}`),
      fc.stringMatching(/^[A-Za-z0-9_-]{8,32}$/).map((body) => `sk-ant-${body}`),
      fc.stringMatching(/^[A-Za-z0-9_]{8,32}$/).map((body) => `trp_${body}`),
    );
    fc.assert(
      fc.property(key, around, (secret, [before, after]) => {
        expect(scrubText(`${before}${secret}${after}`)).not.toContain(secret);
      }),
    );
  });

  it('drops secrets given by name, and credentials in headers', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('password', 'token', 'api_key', 'secret', 'authorization', 'dsn'),
        fc.constantFrom('=', ': ', '":"', "='"),
        fc.stringMatching(/^[A-Za-z0-9.~+/-]{6,40}$/),
        (name, separator, value) => {
          expect(scrubText(`${name}${separator}${value}`)).not.toContain(value);
        },
      ),
    );
    expect(scrubText('Authorization: Bearer abc.def.ghi')).toBe('Authorization: Bearer [redacted]');
    expect(scrubText('sent Basic dXNlcjpwYXNz to the API')).toBe(
      'sent Basic [redacted] to the API',
    );
  });

  it("keeps a URL's address and drops its query and fragment", () => {
    expect(scrubText('GET https://checkout.stripe.com/c/pay/cs_test_a1#fid=abc failed (502)')).toBe(
      'GET https://checkout.stripe.com/c/pay/cs_test_a1 failed (502)',
    );
    expect(scrubText('see http://localhost:4000/p/x?ref=ada&token=abc')).toBe(
      'see http://localhost:4000/p/x',
    );
  });

  it('drops ids, addresses on the network and long tokens, and keeps plain words', () => {
    expect(scrubText('project 0190f1c2-3a4b-7c5d-8e6f-0123456789ab not found')).toBe(
      'project [id] not found',
    );
    expect(scrubText('connect ECONNREFUSED 10.0.0.12:5432')).toBe('connect ECONNREFUSED [ip]:5432');
    expect(scrubText('from 2001:db8::8a2e:370:7334 again')).toBe('from [ip] again');
    expect(scrubText('page aB3dE5fG7hJ9kL1mN3pQ5r was rotated')).toBe('page [token] was rotated');
    expect(scrubText('The ledger was locked: deadlock detected at 12:30:05')).toBe(
      'The ledger was locked: deadlock detected at 12:30:05',
    );
    expect(scrubText('internationalization_settings_unavailable')).toBe(
      'internationalization_settings_unavailable',
    );
  });

  it('takes time in proportion to the text, however long', () => {
    const length = 50_000;
    const texts = [
      ...['a', 'a.', '1.2.3.', 'http://', 'a@', "o'", 'ab:'].map((unit) =>
        unit.repeat(length / unit.length),
      ),
      `a@${'b'.repeat(length)}`,
      `${'a'.repeat(length)}@`,
      `https://${'a'.repeat(length)}`,
    ];
    const started = performance.now();
    for (const text of texts) scrubText(text);
    // Reading these takes milliseconds; reading them once from each character took seconds each.
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('is idempotent', () => {
    const mixed = fc
      .array(
        fc.oneof(
          fc.emailAddress(),
          fc.webUrl({ withQueryParameters: true, withFragments: true }),
          fc.ipV4(),
          fc.ipV6(),
          fc.uuid(),
          fc.constantFrom(' ', '=', "'", '@', ':', '?', '#', '"', '<', '('),
        ),
        { maxLength: 12 },
      )
      .map((parts) => parts.join(''));
    for (const text of [fc.string({ maxLength: 200 }), mixed]) {
      fc.assert(
        fc.property(text, (value) => {
          const once = scrubText(value);
          expect(scrubText(once)).toBe(once);
        }),
        { numRuns: 1_000 },
      );
    }
  });
});

describe('scrubPath', () => {
  it('makes paths relative to the app, and hides whose machine it is', () => {
    const root = '/Users/ada/repos/troupe/apps/api';
    expect(scrubPath(`file://${root}/src/services/payouts.ts`, root)).toBe(
      'src/services/payouts.ts',
    );
    expect(scrubPath('/Users/ada/.cache/node/lib.js', root)).toBe('~/.cache/node/lib.js');
    expect(scrubPath('/home/runner/work/x.js', root)).toBe('~/work/x.js');
    expect(scrubPath('node:internal/process/task_queues', root)).toBe(
      'node:internal/process/task_queues',
    );
  });
});
