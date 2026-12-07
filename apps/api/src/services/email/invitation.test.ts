import { describe, expect, it } from 'vitest';
import { invitationEmail } from './invitation.js';
import { renderEmail } from './templates.js';

describe('invitation email', () => {
  it('names who invited whom to what, links to the answer, and says until when', () => {
    const rendered = renderEmail(invitationEmail, {
      inviterName: 'Ada <Lovelace>',
      projectTitle: 'Spring & Summer',
      url: 'https://app.troupe.test/invitations/claim#token=abc_123',
      openUntil: '2026-03-15',
    });

    expect(rendered.subject).toBe('Ada <Lovelace> invited you to Spring & Summer on Troupe');
    expect(rendered.text).toContain('Ada <Lovelace> invited you to join "Spring & Summer"');
    expect(rendered.text).toContain('\nhttps://app.troupe.test/invitations/claim#token=abc_123\n');
    expect(rendered.text).toContain('It is open until 2026-03-15.');
    expect(rendered.html).toContain(
      '<p>Ada &lt;Lovelace&gt; invited you to join <strong>Spring &amp; Summer</strong> on Troupe.</p>',
    );
    expect(rendered.html).toContain(
      '<a href="https://app.troupe.test/invitations/claim#token=abc_123">See the invitation</a>',
    );
  });
});
