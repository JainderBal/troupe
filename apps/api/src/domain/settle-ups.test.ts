import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Asset } from './assets.js';
import { Forbidden, InvalidState, Validation } from './errors.js';
import {
  addMonths,
  assertDeclarable,
  assertDeclared,
  assertEvidenceFiles,
  cancelledSettleUp,
  CHECKOUT_REUSE_MARGIN_MS,
  checkoutReusable,
  type DeclarationRules,
  declaredSettleUp,
  isMonth,
  MAX_SETTLE_UP_CENTS,
  MAX_SETTLE_UP_NOTE_LENGTH,
  MAX_SETTLE_UPS_PER_MONTH,
  MIN_SETTLE_UP_CENTS,
  monthAt,
  monthInWords,
  monthToRemind,
  openedSettleUp,
  paidSettleUp,
  parseDeclaration,
  remindsOf,
  reservedSettleUp,
  type SettleUp,
  type SettleUpInput,
  sourceToDeclare,
} from './settle-ups.js';
import type { RevenueSource } from './terms.js';

const at = new Date('2027-03-20T10:00:00.000Z');
const later = new Date('2027-03-20T11:00:00.000Z');
const ada = '00000000-0000-7000-8000-00000000000a';
const grace = '00000000-0000-7000-8000-00000000000b';
const projectId = '00000000-0000-7000-8000-0000000000f1';
const fileId = '00000000-0000-7000-8000-0000000000a1';
const otherFileId = '00000000-0000-7000-8000-0000000000a2';

const ADSENSE: RevenueSource = {
  key: 'adsense',
  label: 'AdSense on the shared upload',
  kind: 'settled_up',
  receiverId: grace,
};
const SALES: RevenueSource = {
  key: 'sales',
  label: 'Course sales',
  kind: 'through_troupe',
  receiverId: null,
};
const terms = { sources: [SALES, ADSENSE], currency: 'cad' as const };
const rules: DeclarationRules = {
  terms,
  userId: grace,
  firstMonth: '2027-01',
  thisMonth: '2027-03',
};
const input: SettleUpInput = { sourceKey: 'adsense', month: '2027-02', amountCents: 41_250 };

function fieldCodes(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof Validation) {
      expect(error.code).toBe('settle_up_invalid');
      return error.fieldErrors.map(({ path, code }) => `${path}: ${code}`);
    }
    throw error;
  }
  throw new Error('It was not refused.');
}

function declared(): SettleUp {
  return declaredSettleUp(
    { id: '00000000-0000-7000-8000-0000000000c1', projectId, declaredBy: grace },
    {
      sourceKey: 'adsense',
      month: '2027-02',
      amountCents: 41_250,
      currency: 'cad',
      links: [],
      assetIds: [],
      note: null,
    },
    at,
  );
}

describe('sourceToDeclare', () => {
  it('finds the settled-up source its receiver declares, by key', () => {
    expect(sourceToDeclare(terms, 'adsense', grace)).toEqual(ADSENSE);
  });

  it('finds none without terms, by another key, or of another kind', () => {
    expect(sourceToDeclare(null, 'adsense', grace)).toBeNull();
    expect(sourceToDeclare(terms, 'patreon', grace)).toBeNull();
    expect(sourceToDeclare(terms, 'sales', grace)).toBeNull();
  });

  it('refuses anyone but its receiver, naming the source', () => {
    const refusal = (() => {
      try {
        sourceToDeclare(terms, 'adsense', ada);
      } catch (error) {
        return error;
      }
      return null;
    })();
    expect(refusal).toBeInstanceOf(Forbidden);
    expect(refusal).toMatchObject({ code: 'not_receiver', details: { sourceKey: 'adsense' } });
  });
});

describe('parseDeclaration', () => {
  it("cleans what the receiver declares, in the terms' currency", () => {
    expect(
      parseDeclaration(
        {
          ...input,
          links: ['  https://example.com/report  ', ''],
          assetIds: [fileId],
          note: '  February,\r\nafter the  fee.  ',
        },
        rules,
      ),
    ).toEqual({
      sourceKey: 'adsense',
      month: '2027-02',
      amountCents: 41_250,
      currency: 'cad',
      links: ['https://example.com/report'],
      assetIds: [fileId],
      note: 'February,\nafter the  fee.',
    });
  });

  it('takes nothing at all, and no evidence', () => {
    expect(parseDeclaration({ ...input, amountCents: 0, note: '   ' }, rules)).toMatchObject({
      amountCents: 0,
      links: [],
      assetIds: [],
      note: null,
    });
  });

  it('takes the months from the project’s first to this one', () => {
    for (const month of ['2027-01', '2027-02', '2027-03']) {
      expect(parseDeclaration({ ...input, month }, rules).month).toBe(month);
    }
    expect(fieldCodes(() => parseDeclaration({ ...input, month: '2026-12' }, rules))).toEqual([
      'month: month_too_early',
    ]);
    expect(fieldCodes(() => parseDeclaration({ ...input, month: '2027-04' }, rules))).toEqual([
      'month: month_in_future',
    ]);
    for (const month of ['2027-3', '2027-13', '2027-00', 'March', '2027-03-01']) {
      expect(fieldCodes(() => parseDeclaration({ ...input, month }, rules))).toEqual([
        'month: month_invalid',
      ]);
    }
  });

  it('takes 0, or from 1 to 100,000 units in whole cents', () => {
    for (const amountCents of [0, MIN_SETTLE_UP_CENTS, MAX_SETTLE_UP_CENTS]) {
      expect(parseDeclaration({ ...input, amountCents }, rules).amountCents).toBe(amountCents);
    }
    for (const amountCents of [1, 99, -100, 100.5, MAX_SETTLE_UP_CENTS + 1, Number.NaN]) {
      expect(fieldCodes(() => parseDeclaration({ ...input, amountCents }, rules))).toEqual([
        'amountCents: amount_invalid',
      ]);
    }
  });

  it('lists everything wrong at once', () => {
    expect(
      fieldCodes(() =>
        parseDeclaration(
          {
            sourceKey: 'sales',
            month: 'last month',
            amountCents: 50,
            links: ['http://example.com/a', 'https://example.com/b', 'https://example.com/b'],
            assetIds: [fileId, 'not-a-file', fileId],
            note: 'x'.repeat(MAX_SETTLE_UP_NOTE_LENGTH + 1),
          },
          rules,
        ),
      ),
    ).toEqual([
      'sourceKey: not_settled_up',
      'month: month_invalid',
      'amountCents: amount_invalid',
      'links.0: url_not_https',
      'links.2: link_repeated',
      'assetIds.1: file_not_found',
      'assetIds.2: file_repeated',
      'note: note_too_long',
    ]);
  });

  it('takes up to 5 links and 5 files', () => {
    const links = (count: number) =>
      Array.from({ length: count }, (_, index) => `https://example.com/${String(index)}`);
    const files = (count: number) =>
      Array.from(
        { length: count },
        (_, index) => `00000000-0000-7000-8000-0000000000b${String(index)}`,
      );
    expect(
      parseDeclaration({ ...input, links: links(5), assetIds: files(5) }, rules),
    ).toMatchObject({ links: links(5), assetIds: files(5) });
    expect(
      fieldCodes(() => parseDeclaration({ ...input, links: links(6), assetIds: files(6) }, rules)),
    ).toEqual(['links: too_many_links', 'assetIds: too_many_files']);
  });

  it('refuses anyone but the receiver before anything else', () => {
    expect(() => parseDeclaration({ ...input, month: 'x' }, { ...rules, userId: ada })).toThrow(
      Forbidden,
    );
  });

  it('refuses every source before the first terms', () => {
    expect(fieldCodes(() => parseDeclaration(input, { ...rules, terms: null }))).toEqual([
      'sourceKey: not_settled_up',
    ]);
  });
});

describe('assertEvidenceFiles', () => {
  const file = (id: string, mediaType: string): Pick<Asset, 'id' | 'kind' | 'file'> => ({
    id,
    kind: 'file',
    file: { name: 'report', mediaType, size: 1_000, key: 'k' } as Asset['file'],
  });

  it("takes the project's complete files that aren't videos", () => {
    expect(() =>
      assertEvidenceFiles(
        [fileId, otherFileId],
        [file(fileId, 'image/png'), file(otherFileId, 'application/pdf')],
        new Set(),
      ),
    ).not.toThrow();
  });

  it('names each file it refuses', () => {
    const link: Pick<Asset, 'id' | 'kind' | 'file'> = { id: otherFileId, kind: 'link', file: null };
    const video = '00000000-0000-7000-8000-0000000000a3';
    const pending = '00000000-0000-7000-8000-0000000000a4';
    expect(
      fieldCodes(() =>
        assertEvidenceFiles(
          [fileId, otherFileId, video, pending],
          [link, file(video, 'video/mp4')],
          new Set([pending]),
        ),
      ),
    ).toEqual([
      'assetIds.0: file_not_found',
      'assetIds.1: not_a_file',
      'assetIds.2: video_file',
      'assetIds.3: file_incomplete',
    ]);
  });
});

describe('a settle-up', () => {
  it('waits to be paid in once declared', () => {
    expect(declared()).toMatchObject({
      status: 'declared',
      declaredAt: at,
      payAttempts: 0,
      checkoutSessionId: null,
      paidAt: null,
      updatedAt: at,
    });
  });

  it('is paid at once when nothing came in', () => {
    const nothing = declaredSettleUp(
      { id: 'id', projectId, declaredBy: grace },
      {
        sourceKey: 'adsense',
        month: '2027-02',
        amountCents: 0,
        currency: 'cad',
        links: [],
        assetIds: [],
        note: null,
      },
      at,
    );
    expect(nothing).toMatchObject({ status: 'paid', paidAt: at, paymentIntentId: null });
  });

  it('takes an attempt, keeps its Checkout, then is paid or cancelled', () => {
    const reserved = reservedSettleUp(declared(), later);
    expect(reserved).toMatchObject({ payAttempts: 1, updatedAt: later });
    const expiresAt = new Date(later.getTime() + 60 * 60_000);
    const opened = openedSettleUp(reserved, { id: 'cs_test_a', expiresAt }, later);
    expect(opened).toMatchObject({ checkoutSessionId: 'cs_test_a', checkoutExpiresAt: expiresAt });
    expect(paidSettleUp(opened, 'pi_test_a', later)).toMatchObject({
      status: 'paid',
      paymentIntentId: 'pi_test_a',
      paidAt: later,
    });
    expect(cancelledSettleUp(opened, later)).toMatchObject({
      status: 'cancelled',
      cancelledAt: later,
      paidAt: null,
    });
  });
});

describe('assertDeclarable', () => {
  it('takes another declaration while none waits and the month has room', () => {
    expect(() => assertDeclarable([])).not.toThrow();
    const done = Array.from({ length: MAX_SETTLE_UPS_PER_MONTH - 1 }, (_, index) => ({
      status: index % 2 === 0 ? ('paid' as const) : ('cancelled' as const),
    }));
    expect(() => assertDeclarable(done)).not.toThrow();
  });

  it('refuses one while another waits to be paid in', () => {
    expect(() => assertDeclarable([{ status: 'paid' }, { status: 'declared' }])).toThrow(
      expect.objectContaining({ code: 'settle_up_open' }),
    );
  });

  it('refuses the twenty-first of a month', () => {
    const full = Array.from({ length: MAX_SETTLE_UPS_PER_MONTH }, () => ({
      status: 'cancelled' as const,
    }));
    expect(() => assertDeclarable(full)).toThrow(InvalidState);
    expect(() => assertDeclarable(full)).toThrow(
      expect.objectContaining({ code: 'too_many_settle_ups' }),
    );
  });
});

describe('assertDeclared', () => {
  it('passes only what waits to be paid in', () => {
    expect(() => assertDeclared({ status: 'declared' })).not.toThrow();
    expect(() => assertDeclared({ status: 'paid' })).toThrow(
      expect.objectContaining({ code: 'settle_up_paid' }),
    );
    expect(() => assertDeclared({ status: 'cancelled' })).toThrow(
      expect.objectContaining({ code: 'settle_up_cancelled' }),
    );
  });
});

describe('checkoutReusable', () => {
  it('hands out a Checkout only while it stays open a while yet', () => {
    const now = at;
    const ending = (ms: number) => ({
      checkoutSessionId: 'cs_test_a',
      checkoutExpiresAt: new Date(now.getTime() + ms),
    });
    expect(checkoutReusable({ checkoutSessionId: null, checkoutExpiresAt: null }, now)).toBe(false);
    expect(checkoutReusable(ending(CHECKOUT_REUSE_MARGIN_MS), now)).toBe(false);
    expect(checkoutReusable(ending(CHECKOUT_REUSE_MARGIN_MS + 1), now)).toBe(true);
    expect(checkoutReusable(ending(-1), now)).toBe(false);
  });
});

describe('months', () => {
  it('knows a month when it sees one', () => {
    expect(['2027-01', '2027-12', '0001-06'].every(isMonth)).toBe(true);
    expect(['2027-1', '2027-13', '2027-00', '27-01', '2027-01-01', ''].some(isMonth)).toBe(false);
  });

  it('adds and takes away months across years', () => {
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    expect(addMonths('2027-12', 1)).toBe('2028-01');
    expect(addMonths('2027-03', 11)).toBe('2028-02');
    expect(addMonths('2027-03', -27)).toBe('2024-12');
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 9_000 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: -1_000, max: 1_000 }),
        (year, month, count) => {
          const start = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
          const moved = addMonths(start, count);
          return isMonth(moved) && addMonths(moved, -count) === start;
        },
      ),
    );
  });

  it('says a month in words', () => {
    expect(monthInWords('2027-03')).toBe('March 2027');
    expect(monthInWords('2026-12')).toBe('December 2026');
  });

  it("finds the month a time falls in, in the project's time zone", () => {
    const newYear = new Date('2027-01-01T03:00:00.000Z');
    expect(monthAt(newYear, 'UTC')).toBe('2027-01');
    expect(monthAt(newYear, 'America/Toronto')).toBe('2026-12');
    expect(monthAt(newYear, 'Not/AZone')).toBe('2027-01');
  });

  it('reminds of last month from 9:00 on the first, in the time zone', () => {
    const firstOfApril = (time: string) => new Date(`2027-04-01T${time}.000Z`);
    expect(monthToRemind(firstOfApril('08:59:59'), 'UTC')).toBeNull();
    expect(monthToRemind(firstOfApril('09:00:00'), 'UTC')).toBe('2027-03');
    // 10:30 in Paris, and 01:30 in Los Angeles.
    expect(monthToRemind(firstOfApril('08:30:00'), 'Europe/Paris')).toBe('2027-03');
    expect(monthToRemind(firstOfApril('08:30:00'), 'America/Los_Angeles')).toBeNull();
    expect(monthToRemind(new Date('2027-04-15T00:00:00.000Z'), 'UTC')).toBe('2027-03');
    expect(monthToRemind(new Date('2027-01-02T00:00:00.000Z'), 'UTC')).toBe('2026-12');
    expect(monthToRemind(firstOfApril('12:00:00'), 'Not/AZone')).toBeNull();
  });

  it('reminds from the release month to the end date’s, or for a year without one', () => {
    const open = { releaseDate: '2027-03-15', endDate: null };
    expect(remindsOf(open, '2027-02')).toBe(false);
    expect(remindsOf(open, '2027-03')).toBe(true);
    expect(remindsOf(open, '2028-02')).toBe(true);
    expect(remindsOf(open, '2028-03')).toBe(false);
    const ending = { releaseDate: '2027-03-15', endDate: '2027-06-30' };
    expect(remindsOf(ending, '2027-06')).toBe(true);
    expect(remindsOf(ending, '2027-07')).toBe(false);
    expect(remindsOf({ releaseDate: null, endDate: '2027-06-30' }, '2027-04')).toBe(false);
  });
});
