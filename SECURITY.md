# Security

Troupe moves money and holds people's personal data, so every report of a vulnerability gets an
answer.

## Reporting a vulnerability

Please don't open a public issue. Report it privately through GitHub's
[security advisories](https://github.com/JainderBal/troupe/security/advisories/new) for this
repository, with:

- what you found and where (a route, a tool, a page),
- how to reproduce it, step by step,
- what someone could do with it.

We acknowledge a report within 3 working days and say what we will do about it within 10. What
puts money or personal data at risk is fixed first. We credit you in the fix unless you'd rather
we didn't.

## Please don't

- touch anyone else's account, money or data: use your own test accounts and Stripe's test mode;
- run load tests, or anything else that slows the service down for others;
- use social engineering on our users or on anyone working on Troupe.

Research that keeps to these rules, in good faith, is welcome, and we won't pursue it.

## What is in scope

The API, the worker, the MCP endpoint at `/mcp`, the typed client and this repository. Stripe,
Clerk and Resend run their own programs for their services.

## Vulnerable dependencies

CI audits the dependencies of every pull request and fails on a high or critical advisory. Once
an advisory is published, it is fixed, by updating the package or replacing it, within:

| Severity         | In what runs in production | Only in development and tests |
| ---------------- | -------------------------- | ----------------------------- |
| Critical or high | 7 days                     | 30 days                       |
| Moderate         | 30 days                    | the next routine update       |
| Low              | the next routine update    | the next routine update       |

Dependencies are brought up to date at least once a month otherwise. An advisory with no fix yet
is recorded in the ASVS review, with why Troupe can or can't reach it.

## How Troupe is defended

[`docs/security/threat-model.md`](docs/security/threat-model.md) lists what an attacker could
want, where they could reach it and what stops them, and
[`docs/security/asvs-l1.md`](docs/security/asvs-l1.md) records the OWASP ASVS level 1 review.
