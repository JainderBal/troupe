import { describe, expect, it } from 'vitest';
import {
  BRIEF_LIST_LIMIT,
  type BriefFacts,
  type BriefSources,
  briefFacts,
  checkSummary,
  DUE_SOON_DAYS,
  isQuiet,
  MAX_BRIEF_SUMMARY_LENGTH,
  renderBrief,
  templateSummary,
} from './briefs.js';
import { MAX_MESSAGE_LENGTH } from './chat.js';
import type { TaskProposal } from './task-proposals.js';
import type { Task } from './tasks.js';
import type { TermsProposal } from './terms.js';
import { textLength } from './text.js';

const ADA = '00000000-0000-7000-8000-00000000000a';
const GRACE = '00000000-0000-7000-8000-00000000000b';
const ALAN = '00000000-0000-7000-8000-00000000000c';
const GONE = '00000000-0000-7000-8000-00000000000d';
const PROJECT = '00000000-0000-7000-8000-0000000000aa';
const DAY = '2026-02-10';
const SINCE = new Date('2026-02-09T08:00:00.000Z');
const AT = new Date('2026-02-01T09:00:00.000Z');

let numbers = 0;
function task(overrides: Partial<Task> = {}): Task {
  numbers += 1;
  return {
    id: `00000000-0000-7000-8000-${String(numbers).padStart(12, '0')}`,
    projectId: PROJECT,
    number: numbers,
    title: `Task ${String(numbers)}`,
    description: null,
    kind: 'work',
    assigneeId: null,
    dueDate: null,
    status: 'todo',
    blockedReason: null,
    doneAt: null,
    priority: 'normal',
    labels: [],
    rank: 'i',
    deliverableKey: null,
    requiresReview: false,
    createdBy: ADA,
    createdAt: AT,
    updatedAt: AT,
    version: 1,
    ...overrides,
  };
}

function proposal(id: string, overrides: Partial<TaskProposal> = {}): TaskProposal {
  return {
    id,
    projectId: PROJECT,
    title: `Proposal ${id.slice(-2)}`,
    description: null,
    kind: 'work',
    suggestedAssigneeId: null,
    dueDate: null,
    sourceMessageIds: [],
    status: 'pending',
    proposedBy: GRACE,
    via: 'claude_code',
    createdAt: AT,
    decidedBy: null,
    decidedAt: null,
    taskId: null,
    rejectReason: null,
    version: 1,
    ...overrides,
  };
}

function sources(overrides: Partial<BriefSources> = {}): BriefSources {
  return {
    day: DAY,
    since: SINCE,
    tasks: [],
    people: new Map([
      [ADA, 'Ada'],
      [GRACE, 'Grace'],
      [ALAN, 'Alan'],
    ]),
    proposals: [],
    pendingProposals: 0,
    terms: null,
    memberIds: [ADA, GRACE, ALAN],
    ...overrides,
  };
}

const refs = (list: { readonly items: readonly { readonly ref: string }[] }) =>
  list.items.map(({ ref }) => ref);

/** A board on 10 February 2026, with a little of everything. */
function knownFacts(): BriefFacts {
  const after = (minutes: number) => new Date(SINCE.getTime() + minutes * 60_000);
  return briefFacts(
    sources({
      tasks: [
        task({
          number: 1,
          title: 'Cut the trailer',
          status: 'done',
          doneAt: after(30),
          assigneeId: GRACE,
        }),
        task({ number: 2, title: 'Write the *launch* post', status: 'done', doneAt: after(90) }),
        task({
          number: 3,
          title: 'Colour grade',
          status: 'in_progress',
          assigneeId: GRACE,
          dueDate: '2026-02-11',
        }),
        task({
          number: 4,
          title: 'Book the bus',
          status: 'blocked',
          blockedReason: 'Waiting for the quote',
          assigneeId: ALAN,
          dueDate: '2026-02-08',
        }),
        task({ number: 5, title: 'Final mix', status: 'in_review', assigneeId: ADA }),
        task({ number: 6, title: 'Order the [posters](https://example.com)', dueDate: DAY }),
      ],
      proposals: [proposal('00000000-0000-7000-8000-0000000000b1', { title: 'Hire a driver' })],
      pendingProposals: 1,
      terms: {
        version: 2,
        acceptances: [{ userId: ADA, acceptedAt: AT }],
      } as unknown as TermsProposal,
    }),
  );
}

describe('briefFacts', () => {
  it('sorts the board into what was done, what is moving or stuck and what waits for review', () => {
    const later = new Date(SINCE.getTime() + 60_000);
    const earlier = new Date(SINCE.getTime() - 60_000);
    const doneLate = task({ status: 'done', doneAt: new Date(later.getTime() + 60_000) });
    const doneFirst = task({ status: 'done', doneAt: later, assigneeId: GRACE });
    const doneAtSince = task({ status: 'done', doneAt: SINCE });
    const doneBefore = task({ status: 'done', doneAt: earlier });
    const working = task({ status: 'in_progress', assigneeId: ALAN, dueDate: '2026-02-20' });
    const stuck = task({ status: 'blocked', blockedReason: 'Waiting on the venue' });
    const review = task({ status: 'in_review', assigneeId: GRACE });
    const todo = task();

    const facts = briefFacts(
      sources({
        tasks: [doneLate, review, doneAtSince, todo, stuck, doneFirst, working, doneBefore],
      }),
    );

    // In the order it was done; only after `since`.
    expect(refs(facts.done)).toEqual([doneFirst, doneLate].map(({ number }) => `T-${number}`));
    expect(facts.done.items[0]).toEqual({
      taskId: doneFirst.id,
      ref: `T-${String(doneFirst.number)}`,
      title: doneFirst.title,
      assignee: { userId: GRACE, name: 'Grace' },
      dueDate: null,
    });
    expect(facts.inProgress).toEqual({
      items: [
        {
          taskId: working.id,
          ref: `T-${String(working.number)}`,
          title: working.title,
          assignee: { userId: ALAN, name: 'Alan' },
          dueDate: '2026-02-20',
        },
      ],
      total: 1,
    });
    expect(facts.blocked.items).toEqual([
      expect.objectContaining({ taskId: stuck.id, reason: 'Waiting on the venue' }),
    ]);
    expect(refs(facts.inReview)).toEqual([`T-${String(review.number)}`]);
    expect(facts.since).toBe(SINCE.toISOString());
    expect(facts.day).toBe(DAY);
  });

  it.each([
    ['2026-02-01', 'overdue'],
    ['2026-02-09', 'overdue'],
    ['2026-02-10', 'dueSoon'],
    ['2026-02-12', 'dueSoon'],
    ['2026-02-13', null],
  ] as const)('puts an open task due %s in %s', (dueDate, list) => {
    expect(DUE_SOON_DAYS).toBe(3);
    const facts = briefFacts(sources({ tasks: [task({ dueDate })] }));
    expect([facts.overdue.total, facts.dueSoon.total]).toEqual([
      list === 'overdue' ? 1 : 0,
      list === 'dueSoon' ? 1 : 0,
    ]);
  });

  it('lists what is due soonest first, and never work that is done', () => {
    const late = task({ dueDate: '2026-02-11' });
    const soon = task({ dueDate: '2026-02-10', status: 'in_progress' });
    const sameDay = task({ dueDate: '2026-02-10' });
    const finished = task({ dueDate: '2026-02-10', status: 'done', doneAt: new Date() });
    const missed = task({ dueDate: '2026-02-03', status: 'blocked', blockedReason: 'Music' });
    const facts = briefFacts(sources({ tasks: [late, finished, sameDay, missed, soon] }));
    expect(refs(facts.dueSoon)).toEqual(
      [soon, sameDay, late].map(({ number }) => `T-${String(number)}`),
    );
    expect(refs(facts.overdue)).toEqual([`T-${String(missed.number)}`]);
  });

  it(`names at most ${String(BRIEF_LIST_LIMIT)} items in a list and counts the rest`, () => {
    const working = Array.from({ length: BRIEF_LIST_LIMIT + 2 }, () =>
      task({ status: 'in_progress' }),
    );
    const facts = briefFacts(sources({ tasks: [...working].reverse() }));
    expect(facts.inProgress.total).toBe(BRIEF_LIST_LIMIT + 2);
    expect(refs(facts.inProgress)).toEqual(
      working.slice(0, BRIEF_LIST_LIMIT).map(({ number }) => `T-${String(number)}`),
    );
  });

  it('names nobody it does not know, and nobody for an unassigned task', () => {
    const facts = briefFacts(
      sources({ tasks: [task({ status: 'in_progress', assigneeId: GONE }), task()] }),
    );
    expect(facts.inProgress.items[0]?.assignee).toBeNull();
  });

  it('lists the pending proposals as given, counted apart', () => {
    const newest = proposal('00000000-0000-7000-8000-0000000000b2', { proposedBy: GONE });
    const older = proposal('00000000-0000-7000-8000-0000000000b1');
    const facts = briefFacts(sources({ proposals: [newest, older], pendingProposals: 9 }));
    expect(facts.proposals).toEqual({
      items: [
        { proposalId: newest.id, title: newest.title, proposedBy: null },
        { proposalId: older.id, title: older.title, proposedBy: { userId: GRACE, name: 'Grace' } },
      ],
      total: 9,
    });
    // A count taken a moment earlier never says fewer than the list names.
    expect(
      briefFacts(sources({ proposals: [newest, older], pendingProposals: 1 })).proposals.total,
    ).toBe(2);
  });

  it('says who has yet to accept the open terms, in the order they joined', () => {
    const terms = {
      version: 3,
      acceptances: [{ userId: GRACE, acceptedAt: AT }],
    } as unknown as TermsProposal;
    expect(briefFacts(sources({ terms })).terms).toEqual({
      version: 3,
      waitingOn: [
        { userId: ADA, name: 'Ada' },
        { userId: ALAN, name: 'Alan' },
      ],
    });
    expect(briefFacts(sources()).terms).toBeNull();
  });

  it('gives the same facts for the same records', () => {
    const records = sources({
      tasks: [task({ status: 'in_progress' }), task({ dueDate: '2026-02-11' })],
    });
    expect(briefFacts(records)).toEqual(briefFacts(records));
  });
});

describe('isQuiet', () => {
  it('is quiet only with nothing done, open, due or waiting', () => {
    expect(isQuiet(briefFacts(sources()))).toBe(true);
    expect(isQuiet(briefFacts(sources({ tasks: [task()] })))).toBe(true);
    expect(isQuiet(briefFacts(sources({ tasks: [task({ status: 'in_progress' })] })))).toBe(false);
    expect(isQuiet(briefFacts(sources({ tasks: [task({ dueDate: DAY })] })))).toBe(false);
    expect(isQuiet(briefFacts(sources({ pendingProposals: 1 })))).toBe(false);
    const terms = { version: 1, acceptances: [] } as unknown as TermsProposal;
    expect(isQuiet(briefFacts(sources({ terms })))).toBe(false);
  });
});

describe('the template brief', () => {
  it('matches its snapshot for a known board', () => {
    const facts = knownFacts();
    const summary = templateSummary(facts);
    expect(summary).toMatchInlineSnapshot(
      `"2 tasks were finished since the last brief. On the board: 1 in progress, 1 blocked and 1 waiting for review. Dates: 1 overdue and 2 due in the next 3 days. 1 proposed task waits for a decision. Terms version 2 wait on 2 members."`,
    );
    expect(renderBrief({ kind: 'daily', facts, summary })).toMatchInlineSnapshot(`
      "**Daily brief · Tue 10 Feb**

      2 tasks were finished since the last brief. On the board: 1 in progress, 1 blocked and 1 waiting for review. Dates: 1 overdue and 2 due in the next 3 days. 1 proposed task waits for a decision. Terms version 2 wait on 2 members.

      **Done**
      - T-1 Cut the trailer · Grace
      - T-2 Write the \\*launch\\* post

      **In progress**
      - T-3 Colour grade · Grace · due 11 Feb

      **Blocked**
      - T-4 Book the bus · Alan — Waiting for the quote

      **Waiting for review**
      - T-5 Final mix · Ada

      **Overdue**
      - T-4 Book the bus · Alan · due 8 Feb

      **Due soon**
      - T-6 Order the \\[posters\\](https://example.com) · due 10 Feb
      - T-3 Colour grade · Grace · due 11 Feb

      **Proposed tasks**
      - Hire a driver · proposed by Grace

      **Terms**
      - Version 2 waits on Grace and Alan to accept."
    `);
  });

  it('says when nothing was finished, and titles an asked-for brief apart from the daily one', () => {
    const facts = briefFacts(sources());
    expect(templateSummary(facts)).toBe('No tasks were finished since the last brief.');
    expect(renderBrief({ kind: 'on_demand', facts, summary: templateSummary(facts) })).toBe(
      '**Brief · Tue 10 Feb**\n\nNo tasks were finished since the last brief.',
    );
  });

  it('counts one of a kind as one', () => {
    const facts = briefFacts(
      sources({
        tasks: [task({ status: 'done', doneAt: new Date(SINCE.getTime() + 1) })],
        proposals: [proposal('00000000-0000-7000-8000-0000000000b1')],
        pendingProposals: 1,
        terms: { version: 1, acceptances: [] } as unknown as TermsProposal,
        memberIds: [ADA],
      }),
    );
    expect(templateSummary(facts)).toBe(
      '1 task was finished since the last brief. 1 proposed task waits for a decision. ' +
        'Terms version 1 wait on 1 member.',
    );
  });

  it('shows what people wrote as text, cut short', () => {
    const facts = briefFacts(
      sources({
        tasks: [
          task({
            status: 'in_progress',
            title: `<img src=x> ${'Long '.repeat(30)}`,
            assigneeId: GRACE,
          }),
        ],
      }),
    );
    const body = renderBrief({ kind: 'daily', facts, summary: '**Bold** claim' });
    expect(body).toContain('\\*\\*Bold\\*\\* claim');
    const line = body.split('\n').find((text) => text.startsWith('- T-'))!;
    expect(line).toMatch(/^- T-\d+ \\<img src=x\\> (Long )+Lon…?.* · Grace$/u);
    expect(textLength(line.split(' · ')[0]!)).toBeLessThanOrEqual(`- T-99 `.length + 80 + 4);
  });

  it('names fewer items, never cutting a list, when the message would run too long', () => {
    const many = (overrides: Partial<Task>) =>
      Array.from({ length: BRIEF_LIST_LIMIT + 3 }, () =>
        task({ title: 'T'.repeat(200), assigneeId: GRACE, dueDate: '2026-02-11', ...overrides }),
      );
    const facts = briefFacts(
      sources({
        tasks: [
          ...many({ status: 'in_progress' }),
          ...many({ status: 'blocked', blockedReason: 'R'.repeat(500) }),
          ...many({ status: 'in_review' }),
          ...many({ status: 'todo', dueDate: '2026-02-01' }),
          ...many({ status: 'done', doneAt: new Date(SINCE.getTime() + 1) }),
        ],
      }),
    );
    const body = renderBrief({ kind: 'daily', facts, summary: 'S'.repeat(600) });
    expect(textLength(body)).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
    for (const title of ['Done', 'In progress', 'Blocked', 'Waiting for review', 'Overdue']) {
      expect(body).toContain(`**${title}**`);
    }
    expect(body).toMatch(/- and \d+ more/);
  });
});

describe('checkSummary', () => {
  const facts = knownFacts();

  it('takes a summary that only words the facts, on one line', () => {
    const summary =
      '2 tasks were finished since the last brief, T-1 among them.\n\nT-4 is blocked and overdue, ' +
      'and 2 tasks are due in the next 3 days. Terms version 2 wait on 2 members.';
    expect(checkSummary(summary, facts)).toEqual({
      ok: true,
      summary:
        '2 tasks were finished since the last brief, T-1 among them. T-4 is blocked and overdue, ' +
        'and 2 tasks are due in the next 3 days. Terms version 2 wait on 2 members.',
    });
  });

  it.each([
    ['nothing', '  \n ', 'empty'],
    ['too much', 'A'.repeat(MAX_BRIEF_SUMMARY_LENGTH + 1), 'too_long'],
    ['a link', 'Read https://example.com first.', 'link_or_mention'],
    ['a web address', 'Read www.example.com first.', 'link_or_mention'],
    ['a bare domain', 'Pay the deposit at example.com today.', 'link_or_mention'],
    ['an email address', 'Write to grace@example.com.', 'link_or_mention'],
    ['a mention', 'Ask @grace about the trailer.', 'link_or_mention'],
    ['a task that is not in the facts', 'T-99 was finished.', 'unknown_task'],
    [
      'a count the facts do not give',
      '7 tasks were finished since the last brief.',
      'unknown_number',
    ],
    ['a date', 'T-3 is due on 11 February.', 'unknown_number'],
  ] as const)('turns down %s', (_, summary, problem) => {
    expect(checkSummary(summary, facts)).toEqual({ ok: false, problem });
  });

  it('allows the numbers in what people wrote, and reads no number in a task reference', () => {
    const reels = briefFacts(
      sources({
        tasks: [task({ number: 7, title: 'Shoot 12 reels', status: 'in_progress' })],
      }),
    );
    expect(checkSummary('T-7 Shoot 12 reels is in progress.', reels)).toMatchObject({ ok: true });
    expect(checkSummary('T-7 has 13 reels to go.', reels)).toEqual({
      ok: false,
      problem: 'unknown_number',
    });
  });
});
