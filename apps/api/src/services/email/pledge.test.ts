import { describe, expect, it } from 'vitest';
import { pledgeEmail } from './pledge.js';
import { renderEmail } from './templates.js';

const URL = 'https://app.troupe.test/pledges#token=abc_123';

describe('pledge email', () => {
  it('says what was pledged, when the card is charged, and links to the pledge', () => {
    const rendered = renderEmail(pledgeEmail, {
      projectTitle: 'Night <Market>',
      amount: '$30.00',
      rewardTitle: 'Credits & a poster',
      deadline: '2027-01-09 18:00 UTC',
      url: URL,
    });

    expect(rendered.subject).toBe('Your pledge to Night <Market>');
    expect(rendered.text).toContain('Thank you for backing "Night <Market>" on Troupe.');
    expect(rendered.text).toContain('You pledged $30.00 for "Credits & a poster".');
    expect(rendered.text).toContain('reaches its goal by 2027-01-09 18:00 UTC.');
    expect(rendered.text).toContain(`\n${URL}\n`);
    expect(rendered.text).toContain('Anyone with this link can cancel the pledge');
    expect(rendered.html).toContain(
      '<p>Thank you for backing <strong>Night &lt;Market&gt;</strong> on Troupe.</p>',
    );
    expect(rendered.html).toContain('You pledged $30.00 for &quot;Credits &amp; a poster&quot;.');
    expect(rendered.html).toContain(`<a href="${URL}">See or cancel your pledge</a>`);
  });

  it('names no reward when there is none', () => {
    const rendered = renderEmail(pledgeEmail, {
      projectTitle: 'Night Market',
      amount: '$5.00',
      rewardTitle: null,
      deadline: '2027-01-09 18:00 UTC',
      url: URL,
    });

    expect(rendered.text).toContain('You pledged $5.00. Stripe keeps your card');
  });
});
