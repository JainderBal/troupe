import { describe, expect, it } from 'vitest';
import {
  pledgeEmail,
  pledgeEndedEmail,
  pledgePaidEmail,
  pledgePaymentFailedEmail,
  pledgeRefundedEmail,
} from './pledge.js';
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

describe('emails once the deadline has passed (#98)', () => {
  const pledge = {
    projectTitle: 'Night <Market>',
    amount: '$30.00',
    rewardTitle: 'Credits & a poster',
  };

  it('thanks a backer whose pledge is paid', () => {
    const rendered = renderEmail(pledgePaidEmail, pledge);

    expect(rendered.subject).toBe('Your pledge to Night <Market> is paid');
    expect(rendered.text).toContain(
      '"Night <Market>" reached its goal, and your pledge of $30.00 for "Credits & a poster" is paid.',
    );
    expect(rendered.html).toContain('<strong>Night &lt;Market&gt;</strong> reached its goal');
  });

  it('asks a backer whose card was not charged to pay by the end of the week, saying nothing of the card', () => {
    const rendered = renderEmail(pledgePaymentFailedEmail, {
      ...pledge,
      rewardTitle: null,
      payBy: '2027-01-16 18:00 UTC',
      url: URL,
    });

    expect(rendered.subject).toBe("Your pledge to Night <Market> couldn't be charged");
    expect(rendered.text).toContain(
      `Your pledge still counts if you pay by 2027-01-16 18:00 UTC:\n${URL}\n`,
    );
    expect(rendered.text).toContain('This link replaces the one we sent before.');
    expect(rendered.html).toContain(`<a href="${URL}">Pay your pledge</a>`);
    for (const word of ['declined', 'expired', 'ending in', 'Visa', '4242']) {
      expect(rendered.text).not.toContain(word);
      expect(rendered.html).not.toContain(word);
    }
  });

  it.each([
    ['goal_not_reached', `"Night <Market>" didn't reach its goal by its deadline`],
    ['cancelled', 'The team cancelled the campaign for "Night <Market>"'],
    ['not_paid', 'The week to pay your pledge of $30.00 for "Credits & a poster"'],
    ['not_shipped', `"Night <Market>" didn't ship within 90 days of its release date`],
  ] as const)('tells a backer their pledge ended uncharged: %s', (reason, says) => {
    const rendered = renderEmail(pledgeEndedEmail, { ...pledge, reason });

    expect(rendered.subject).toBe('Your pledge to Night <Market> was not charged');
    expect(rendered.text).toContain(says);
    expect(rendered.text).toContain("Troupe has let go of your card: it can't be charged again.");
  });

  it('tells a backer what came back, and what Stripe kept as its fee', () => {
    const rendered = renderEmail(pledgeRefundedEmail, {
      ...pledge,
      reason: 'not_collected',
      refunded: '$28.83',
      fee: '$1.17',
    });

    expect(rendered.subject).toBe('Your pledge to Night <Market> was refunded');
    expect(rendered.text).toContain(
      '$28.83 is on its way back to your card: what you paid, less the $1.17 Stripe kept as its fee.',
    );
    expect(rendered.html).toContain('<strong>Night &lt;Market&gt;</strong> fell short of its goal');
  });

  it.each([
    [
      'cancelled',
      'The team cancelled "Night <Market>", so your pledge',
      'The team cancelled <strong>',
    ],
    [
      'not_shipped',
      `"Night <Market>" didn't ship within 90 days of its release date, so Troupe cancelled it`,
      '<strong>Night &lt;Market&gt;</strong> didn&#39;t ship',
    ],
  ] as const)('tells a backer why they were refunded: %s (#99)', (reason, says, html) => {
    const rendered = renderEmail(pledgeRefundedEmail, {
      ...pledge,
      reason,
      refunded: '$28.83',
      fee: '$1.17',
    });

    expect(rendered.text).toContain(says);
    expect(rendered.text).toContain('less the $1.17 Stripe kept as its fee');
    expect(rendered.html).toContain(html);
  });
});
