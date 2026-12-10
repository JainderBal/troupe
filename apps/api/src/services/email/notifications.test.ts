import { describe, expect, it } from 'vitest';
import {
  applicationAcceptedEmail,
  applicationDeclinedEmail,
  applicationReceivedEmail,
  assignmentEmail,
  campaignEndedEmail,
  cancelRequestedEmail,
  changesRequestedEmail,
  contributionReminderEmail,
  contributionRequestedEmail,
  costReceiptOverdueEmail,
  costReleaseHeldEmail,
  mentionEmail,
  payoutAccountNeededEmail,
  payoutHeldEmail,
  payoutProposedEmail,
  projectCancelledEmail,
  reconciliationMismatchEmail,
  releaseDayEmail,
  settleUpDueEmail,
  shipByWarningEmail,
  submissionApprovedEmail,
  suggestionEmail,
  termsWaitingEmail,
} from './notifications.js';
import { renderEmail } from './templates.js';

const common = {
  actorName: 'Ada <Lovelace>',
  projectTitle: 'Spring & Summer',
  url: 'https://app.troupe.test/notifications',
  settingsUrl: 'https://app.troupe.test/settings/notifications',
};

describe('notification emails', () => {
  it('says who mentioned you where, without the words, and links to it', () => {
    const inThread = renderEmail(mentionEmail, { ...common, place: 'task' });
    expect(inThread.subject).toBe('Ada <Lovelace> mentioned you in Spring & Summer');
    expect(inThread.text).toContain(
      `Ada <Lovelace> mentioned you in a task's thread of "Spring & Summer" on Troupe.`,
    );
    expect(inThread.text).toContain('\nhttps://app.troupe.test/notifications\n');
    expect(inThread.html).toContain(
      '<p>Ada &lt;Lovelace&gt; mentioned you in a task&#39;s thread of <strong>Spring &amp; Summer</strong> on Troupe.</p>',
    );
    expect(renderEmail(mentionEmail, { ...common, place: 'project' }).text).toContain(
      'mentioned you in the chat of',
    );
    expect(renderEmail(mentionEmail, { ...common, place: 'lane' }).text).toContain(
      'mentioned you in your lane of',
    );
  });

  it('names the task given, or the checklist item and its task', () => {
    const task = renderEmail(assignmentEmail, {
      ...common,
      taskTitle: 'Edit <the> trailer',
      itemText: null,
    });
    expect(task.subject).toBe('Ada <Lovelace> gave you a task in Spring & Summer');
    expect(task.text).toContain('gave you the task "Edit <the> trailer" in "Spring & Summer"');
    expect(task.html).toContain('gave you the task <strong>Edit &lt;the&gt; trailer</strong> in');

    const item = renderEmail(assignmentEmail, {
      ...common,
      taskTitle: 'Book the venue',
      itemText: 'Call the <caterer>',
    });
    expect(item.subject).toBe('Ada <Lovelace> gave you a checklist item in Spring & Summer');
    expect(item.text).toContain(
      'gave you "Call the <caterer>", on the checklist of "Book the venue"',
    );
    expect(item.html).toContain(
      'gave you <strong>Call the &lt;caterer&gt;</strong>, on the checklist of <strong>Book the venue</strong>',
    );
  });

  it('says terms wait for you, and which version', () => {
    const rendered = renderEmail(termsWaitingEmail, { ...common, version: 3 });
    expect(rendered.subject).toBe('Terms for Spring & Summer are waiting for you');
    expect(rendered.text).toContain(
      'Ada <Lovelace> proposed terms for "Spring & Summer" on Troupe (version 3).',
    );
    expect(rendered.html).toContain('<a href="https://app.troupe.test/notifications">');
  });

  it('names whom a member suggested by handle, and no address for one by email', () => {
    const byHandle = renderEmail(suggestionEmail, { ...common, inviteeName: 'Grace <Hopper>' });
    expect(byHandle.subject).toBe('Ada <Lovelace> suggested inviting someone to Spring & Summer');
    expect(byHandle.text).toContain('suggested inviting Grace <Hopper> to "Spring & Summer"');
    expect(byHandle.html).toContain('suggested inviting Grace &lt;Hopper&gt; to');

    const byAddress = renderEmail(suggestionEmail, { ...common, inviteeName: null });
    expect(byAddress.text).toContain('suggested inviting someone, by email address, to');
  });

  it('tells owners who applied, and for which role, without what they wrote', () => {
    const rendered = renderEmail(applicationReceivedEmail, { ...common, roleTitle: 'Editor <2>' });
    expect(rendered.subject).toBe('Ada <Lovelace> applied to Spring & Summer');
    expect(rendered.text).toContain(
      'Ada <Lovelace> applied for Editor <2> in "Spring & Summer" on Troupe.',
    );
    expect(rendered.html).toContain(
      '<p>Ada &lt;Lovelace&gt; applied for Editor &lt;2&gt; in <strong>Spring &amp; Summer</strong> on Troupe.</p>',
    );
    expect(renderEmail(applicationReceivedEmail, { ...common, roleTitle: null }).text).toContain(
      'Ada <Lovelace> applied to "Spring & Summer" on Troupe.',
    );
  });

  it('tells an applicant they were declined, naming no owner and keeping the message in the app', () => {
    const { actorName: _owner, ...declined } = {
      ...common,
      roleTitle: 'Editor',
      withMessage: true,
    };
    const rendered = renderEmail(applicationDeclinedEmail, declined);
    expect(rendered.subject).toBe('Your application to Spring & Summer');
    expect(rendered.text).toContain(
      `"Spring & Summer" didn't pick you for Editor this time. They left you a message.`,
    );
    expect(rendered.html).toContain('<strong>Spring &amp; Summer</strong> didn');
    expect(rendered.text).not.toContain('Ada');

    const plain = renderEmail(applicationDeclinedEmail, {
      ...declined,
      roleTitle: null,
      withMessage: false,
    });
    expect(plain.text).toContain(`"Spring & Summer" didn't pick you this time.\n`);
  });

  it('tells an applicant who picked them, and that the plan opens once terms are agreed', () => {
    const rendered = renderEmail(applicationAcceptedEmail, { ...common, roleTitle: 'Editor <2>' });
    expect(rendered.subject).toBe('Your application to Spring & Summer was accepted');
    expect(rendered.text).toContain(
      `Ada <Lovelace> picked you for Editor <2> in "Spring & Summer" on Troupe. Once the team ` +
        `agrees terms that include you, you'll see the plan and the work.`,
    );
    expect(rendered.html).toContain(
      'Ada &lt;Lovelace&gt; picked you for Editor &lt;2&gt; in <strong>Spring &amp; Summer</strong>',
    );
    expect(renderEmail(applicationAcceptedEmail, { ...common, roleTitle: null }).text).toContain(
      'Ada <Lovelace> picked you in "Spring & Summer"',
    );
  });

  it('reminds a member of release day, naming no one, and that they post their part themselves', () => {
    const rendered = renderEmail(releaseDayEmail, {
      projectTitle: 'Spring & Summer',
      releaseDate: '2027-03-12',
      url: common.url,
      settingsUrl: common.settingsUrl,
    });
    expect(rendered.subject).toBe("It's release day for Spring & Summer");
    expect(rendered.text).toContain(
      'Today, 2027-03-12, everyone in "Spring & Summer" posts their own part. Once yours is up, ' +
        'mark it as posted on Troupe, with its link, so the team sees it.',
    );
    expect(rendered.text).toContain('\nhttps://app.troupe.test/notifications\n');
    expect(rendered.html).toContain('everyone in <strong>Spring &amp; Summer</strong> posts');
    expect(rendered.text).not.toContain('Lovelace');
  });

  it('tells a submitter their work was approved, naming the task and no owner', () => {
    const rendered = renderEmail(submissionApprovedEmail, { ...common, taskTitle: 'Cut <it>' });
    expect(rendered.subject).toBe('Your work for Spring & Summer was approved');
    expect(rendered.text).toContain(
      'The owners of "Spring & Summer" approved the work you handed in for "Cut <it>" on Troupe.',
    );
    expect(rendered.text).toContain('\nhttps://app.troupe.test/notifications\n');
    expect(rendered.html).toContain(
      '<p>The owners of <strong>Spring &amp; Summer</strong> approved the work you handed in for <strong>Cut &lt;it&gt;</strong> on Troupe.</p>',
    );
    expect(rendered.text).not.toContain('Lovelace');
  });

  it('tells a submitter who asked for changes, keeping what to change in the app', () => {
    const rendered = renderEmail(changesRequestedEmail, { ...common, taskTitle: 'Cut <it>' });
    expect(rendered.subject).toBe(
      'Ada <Lovelace> asked for changes to your work for Spring & Summer',
    );
    expect(rendered.text).toContain(
      'Ada <Lovelace> asked for changes to the work you handed in for "Cut <it>" in ' +
        '"Spring & Summer" on Troupe. Hand in a new revision once you\'ve made them.',
    );
    expect(rendered.text).toContain(
      'See what to change here:\nhttps://app.troupe.test/notifications\n',
    );
    expect(rendered.html).toContain(
      '<p>Ada &lt;Lovelace&gt; asked for changes to the work you handed in for <strong>Cut &lt;it&gt;</strong>',
    );
  });

  it("tells owners their payments don't match Stripe's, and how many differences, not which", () => {
    const rendered = renderEmail(reconciliationMismatchEmail, { ...common, mismatches: 2 });
    expect(rendered.subject).toBe("Payments in Spring & Summer don't match Stripe's records");
    expect(rendered.text).toContain(
      `Troupe checked the payments of "Spring & Summer" against Stripe's records and found 2 ` +
        "differences it couldn't fix.",
    );
    expect(rendered.text).toContain(
      'See what differs here:\nhttps://app.troupe.test/notifications\n',
    );
    expect(rendered.html).toContain(
      "<p>Troupe checked the payments of <strong>Spring &amp; Summer</strong> against Stripe's records and found 2 differences it couldn't fix.</p>",
    );
    expect(rendered.text).not.toContain('Lovelace');
    expect(renderEmail(reconciliationMismatchEmail, { ...common, mismatches: 1 }).text).toContain(
      'found one difference it',
    );
  });

  it('asks a member the terms pay to set up their payout account, on Stripe', () => {
    const rendered = renderEmail(payoutAccountNeededEmail, {
      ...common,
      url: 'https://app.troupe.test/settings/payouts',
    });
    expect(rendered.subject).toBe('Set up your payout account to be paid for Spring & Summer');
    expect(rendered.text).toContain(
      'The terms of "Spring & Summer" on Troupe pay you. To receive your cut, set up your payout ' +
        'account with Stripe, where you give your bank details: Troupe never sees them.',
    );
    expect(rendered.text).toContain('Set it up here:\nhttps://app.troupe.test/settings/payouts\n');
    expect(rendered.html).toContain(
      '<p>The terms of <strong>Spring &amp; Summer</strong> on Troupe pay you.',
    );
    expect(rendered.html).toContain('<a href="https://app.troupe.test/settings/payouts">');
    // Nobody asked for it: the terms did.
    expect(rendered.text).not.toContain('Lovelace');
  });

  it('says why it was sent, and where to choose which arrive', () => {
    for (const rendered of [
      renderEmail(mentionEmail, { ...common, place: 'project' }),
      renderEmail(termsWaitingEmail, { ...common, version: 1 }),
      renderEmail(applicationReceivedEmail, { ...common, roleTitle: 'Editor' }),
      renderEmail(applicationAcceptedEmail, { ...common, roleTitle: 'Editor' }),
      renderEmail(submissionApprovedEmail, { ...common, taskTitle: 'Cut' }),
      renderEmail(changesRequestedEmail, { ...common, taskTitle: 'Cut' }),
      renderEmail(reconciliationMismatchEmail, { ...common, mismatches: 1 }),
      renderEmail(payoutAccountNeededEmail, common),
      renderEmail(releaseDayEmail, {
        projectTitle: 'Spring & Summer',
        releaseDate: '2027-03-12',
        url: common.url,
        settingsUrl: common.settingsUrl,
      }),
      renderEmail(applicationDeclinedEmail, {
        projectTitle: 'Spring & Summer',
        roleTitle: 'Editor',
        withMessage: false,
        url: common.url,
        settingsUrl: common.settingsUrl,
      }),
    ]) {
      expect(rendered.text).toContain(
        'Choose which you get: https://app.troupe.test/settings/notifications',
      );
      expect(rendered.html).toContain(
        '<a href="https://app.troupe.test/settings/notifications">Choose which you get</a>',
      );
    }
  });

  it("tells everyone in the project how its campaign ended, and what happens to backers' money", () => {
    const funded = renderEmail(campaignEndedEmail, { ...common, outcome: 'funded' });
    expect(funded.subject).toBe('Spring & Summer is funded');
    expect(funded.text).toContain(
      'The campaign for "Spring & Summer" on Troupe collected its goal. What backers paid stays ' +
        'with Troupe until every member approves a payout.',
    );
    expect(funded.text).toContain('\nhttps://app.troupe.test/notifications\n');
    expect(funded.text).not.toContain('Lovelace');

    const failed = renderEmail(campaignEndedEmail, { ...common, outcome: 'failed' });
    expect(failed.subject).toBe('The campaign for Spring & Summer fell short of its goal');
    expect(failed.text).toContain('those who already paid are refunded, less the fee Stripe kept');

    const cancelled = renderEmail(campaignEndedEmail, { ...common, outcome: 'cancelled' });
    expect(cancelled.subject).toBe('Ada <Lovelace> cancelled the campaign for Spring & Summer');
    expect(cancelled.html).toContain(
      '<p>Ada &lt;Lovelace&gt; cancelled the campaign for &quot;Spring &amp; Summer&quot; on Troupe.',
    );
  });

  it('asks everyone yet to approve about a request to cancel the project (#99)', () => {
    const asked = renderEmail(cancelRequestedEmail, common);
    expect(asked.subject).toBe('Ada <Lovelace> asked to cancel Spring & Summer');
    expect(asked.text).toContain(
      'Ada <Lovelace> asked to cancel "Spring & Summer" on Troupe and refund its backers. It is ' +
        'cancelled only if everyone who works in it approves, and one decline ends the request.',
    );
    expect(asked.text).toContain('\nhttps://app.troupe.test/notifications\n');
    expect(asked.html).toContain(
      '<p>Ada &lt;Lovelace&gt; asked to cancel <strong>Spring &amp; Summer</strong> on Troupe',
    );
  });

  it('tells everyone in the project it was cancelled, by its members or by the 90-day rule (#99)', () => {
    const byMembers = renderEmail(projectCancelledEmail, { ...common, by: 'members' });
    expect(byMembers.subject).toBe('Spring & Summer was cancelled');
    expect(byMembers.text).toContain(
      'Everyone who works on "Spring & Summer" approved cancelling it on Troupe. Every backer ' +
        'who paid is refunded what they paid, less the fee Stripe kept, and no one is charged again.',
    );
    expect(byMembers.text).toContain('\nhttps://app.troupe.test/notifications\n');
    expect(byMembers.text).not.toContain('Lovelace');

    const byRule = renderEmail(projectCancelledEmail, { ...common, by: 'ship_by_rule' });
    expect(byRule.text).toContain(
      `"Spring & Summer" didn't ship within 90 days of its release date, so Troupe cancelled it.`,
    );
    expect(byRule.html).toContain(
      '<p>&quot;Spring &amp; Summer&quot; didn&#39;t ship within 90 days of its release date',
    );
  });

  it('asks a member to pay their share of a cost, then reminds them, never asking for a card (#43)', () => {
    const share = {
      ...common,
      url: 'https://app.troupe.test/contributions',
      purpose: 'Studio <rental>',
      amount: '$100.00',
      payBy: '2027-03-15',
      remindedBy: null,
    };
    const asked = renderEmail(contributionRequestedEmail, share);
    expect(asked.subject).toBe('Pay your $100.00 share for Spring & Summer');
    expect(asked.text).toContain(
      'Everyone on "Spring & Summer" approved a shared cost: Studio <rental>. Your share is ' +
        "$100.00, to pay by 2027-03-15. You pay on Stripe's page: Troupe never sees your card.",
    );
    expect(asked.text).toContain('Pay it here:\nhttps://app.troupe.test/contributions\n');
    expect(asked.html).toContain(
      '<p>Everyone on <strong>Spring &amp; Summer</strong> approved a shared cost: Studio ' +
        '&lt;rental&gt;. Your share is <strong>$100.00</strong>, to pay by 2027-03-15.',
    );
    expect(asked.html).toContain('<a href="https://app.troupe.test/contributions">');

    const reminded = renderEmail(contributionReminderEmail, share);
    expect(reminded.subject).toBe('Your $100.00 share for Spring & Summer is unpaid');
    expect(reminded.text).toContain(
      'Your $100.00 share of a cost on "Spring & Summer" (Studio <rental>) is still unpaid. It is ' +
        'due by 2027-03-15.',
    );
    expect(reminded.html).toContain('(Studio &lt;rental&gt;) is still unpaid');
    // Troupe asks, not whoever approved last.
    for (const rendered of [asked, reminded]) expect(rendered.text).not.toContain('Lovelace');
  });

  it('says which member, or whose Claude Code, sent a reminder (#45)', () => {
    const share = {
      ...common,
      url: 'https://app.troupe.test/contributions',
      purpose: 'Studio rental',
      amount: '$100.00',
      payBy: '2027-03-15',
    };
    const byClaude = renderEmail(contributionReminderEmail, {
      ...share,
      remindedBy: "<Ada>'s Claude Code",
    });
    expect(byClaude.subject).toBe('Your $100.00 share for Spring & Summer is unpaid');
    expect(byClaude.text).toContain(
      `<Ada>'s Claude Code sent you a reminder. Your $100.00 share of a cost on "Spring & Summer" ` +
        '(Studio rental) is still unpaid.',
    );
    expect(byClaude.html).toContain(
      '<p>&lt;Ada&gt;&#39;s Claude Code sent you a reminder. Your <strong>$100.00</strong> share',
    );
    const byHand = renderEmail(contributionReminderEmail, { ...share, remindedBy: 'Ada' });
    expect(byHand.text).toMatch(/^Ada sent you a reminder\. Your \$100\.00 share/);
  });

  it("tells a cost's buyer that Troupe holds the money until they can receive it (#44)", () => {
    const held = renderEmail(costReleaseHeldEmail, {
      ...common,
      url: 'https://app.troupe.test/settings/payouts',
      purpose: 'Studio <rental>',
      amount: '$200.00',
      holdUntil: '2027-03-22',
    });
    expect(held.subject).toBe('Members paid $200.00 for Studio <rental>: set up payouts');
    expect(held.text).toContain(
      'Everyone on "Spring & Summer" paid their share of a cost you buy: Studio <rental>. Troupe ' +
        "holds the $200.00 they paid, less Stripe's fees, until your payout account can receive " +
        'it. Unless it can by 2027-03-22, Troupe cancels the cost and gives the money back.',
    );
    expect(held.text).toContain(
      'Set up your payout account here:\nhttps://app.troupe.test/settings/payouts\n',
    );
    expect(held.html).toContain(
      'paid their share of a cost you buy: Studio &lt;rental&gt;. Troupe holds the ' +
        '<strong>$200.00</strong> they paid',
    );
    expect(held.html).toContain('<a href="https://app.troupe.test/settings/payouts">');
    expect(held.text).not.toContain('Lovelace');
  });

  it("tells everyone in a project that a cost's receipt is overdue, its buyer as you (#44)", () => {
    const overdue = { ...common, purpose: 'Studio <rental>' };
    const toTeam = renderEmail(costReceiptOverdueEmail, {
      ...overdue,
      buyerName: 'Grace <Hopper>',
    });
    expect(toTeam.subject).toBe('A receipt is overdue on Spring & Summer');
    expect(toTeam.text).toContain(
      'Grace <Hopper> received the money members paid for a cost on "Spring & Summer" (Studio ' +
        "<rental>) two weeks ago, and hasn't shown what was spent yet. The cost's history shows " +
        'where its money went.',
    );
    expect(toTeam.text).toContain('See it here:\nhttps://app.troupe.test/notifications\n');
    expect(toTeam.html).toContain('<p>Grace &lt;Hopper&gt; received the money members paid');
    const toBuyer = renderEmail(costReceiptOverdueEmail, { ...overdue, buyerName: null });
    expect(toBuyer.text).toContain(
      'You received the money members paid for a cost on "Spring & Summer" (Studio <rental>) ' +
        "two weeks ago, and haven't shown what was spent yet.",
    );
    for (const rendered of [toTeam, toBuyer]) expect(rendered.text).not.toContain('Lovelace');
  });

  it("asks everyone in a project to approve a payout's statement, by hand (#40)", () => {
    const proposed = renderEmail(payoutProposedEmail, {
      ...common,
      url: 'https://app.troupe.test/projects/p1/payouts/x1',
      number: 2,
      statementVersion: 3,
      held: '$1,250.00',
    });
    expect(proposed.subject).toBe('Approve payout 2 for Spring & Summer');
    expect(proposed.text).toContain(
      'Payout 2 of "Spring & Summer" pays out the $1,250.00 it holds, by the terms you agreed: ' +
        'version 3 of its statement waits for your approval. No money moves until everyone who ' +
        'works in the project approves the same version, by hand.',
    );
    expect(proposed.text).toContain(
      'approve it or decline it with a comment:\nhttps://app.troupe.test/projects/p1/payouts/x1\n',
    );
    expect(proposed.html).toContain('<strong>Spring &amp; Summer</strong>');
    expect(proposed.html).toContain('<a href="https://app.troupe.test/projects/p1/payouts/x1">');
    expect(proposed.text).not.toContain('Lovelace');
  });

  it('tells a member that their transfer waits for their payout account (#40)', () => {
    const held = renderEmail(payoutHeldEmail, {
      ...common,
      url: 'https://app.troupe.test/settings/payouts',
      amount: 'CA$400.00',
    });
    expect(held.subject).toBe('CA$400.00 from Spring & Summer waits for you');
    expect(held.text).toContain(
      'Everyone on "Spring & Summer" approved a payout that sends you CA$400.00. Troupe holds ' +
        'it until your payout account can receive money, and sends it as soon as it can.',
    );
    expect(held.text).toContain(
      'Set up your payout account here:\nhttps://app.troupe.test/settings/payouts\n',
    );
    expect(held.html).toContain('sends you <strong>CA$400.00</strong>');
    expect(held.text).not.toContain('Lovelace');
  });

  it('warns everyone in a funded project of the day Troupe cancels it unless it ships (#99)', () => {
    const warned = renderEmail(shipByWarningEmail, {
      ...common,
      shipBy: '2027-08-30',
      cancelOn: '2027-09-04',
    });
    expect(warned.subject).toBe('Spring & Summer is cancelled on 2027-09-04 unless it ships');
    expect(warned.text).toContain(
      'Backers funded "Spring & Summer" on Troupe, which ships by 2027-08-30, 90 days after its ' +
        'release date. Unless it ships, Troupe cancels it on 2027-09-04 and refunds every backer.',
    );
    expect(warned.text).toContain('agree a later release date in new terms');
    expect(warned.text).not.toContain('Lovelace');
    expect(warned.html).toContain(
      '<p>Backers funded <strong>Spring &amp; Summer</strong> on Troupe, which ships by 2027-08-30',
    );
  });

  it('reminds a receiver to declare what their source brought in last month (#100)', () => {
    const due = renderEmail(settleUpDueEmail, {
      projectTitle: 'Spring & Summer',
      label: 'AdSense <shared upload>',
      month: 'March 2027',
      url: 'https://app.troupe.test/projects/p1/settle-ups',
      settingsUrl: 'https://app.troupe.test/settings/notifications',
    });
    expect(due.subject).toBe('What did AdSense <shared upload> bring in during March 2027?');
    expect(due.text).toContain(
      'The terms of "Spring & Summer" on Troupe say the money from "AdSense <shared upload>" lands ' +
        'with you, to be split with the team. Declare what came in during March 2027',
    );
    expect(due.text).toContain('If nothing came in, declare that.');
    expect(due.text).toContain(
      'Declare it here:\nhttps://app.troupe.test/projects/p1/settle-ups\n',
    );
    expect(due.html).toContain('<strong>AdSense &lt;shared upload&gt;</strong>');
    expect(due.html).toContain('<a href="https://app.troupe.test/projects/p1/settle-ups">');
  });
});
