import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { InvalidState, NotFound, Validation } from './errors.js';
import {
  activateOffer,
  type ActivationContext,
  archiveOffer,
  assertOfferLeft,
  assertRoomForOffer,
  changeOffer,
  MAX_OFFER_LIMIT,
  MAX_OFFERS,
  MAX_PRICE_CENTS,
  MIN_PRICE_CENTS,
  needsSync,
  newOffer,
  type Offer,
  type OfferInput,
  offerLeft,
  offerNotFound,
  offerView,
  pageOffers,
  parseOffer,
  priceKeyOf,
  salesLock,
  stripeProductIdOf,
} from './offers.js';
import type { ProjectStatus } from './projects.js';
import { DEFAULT_SOURCE_KEY, type RevenueSource } from './terms.js';

const now = new Date('2026-12-10T10:00:00.000Z');
const later = new Date('2026-12-11T10:00:00.000Z');
const ada = '00000000-0000-7000-8000-000000000001';
const project = '00000000-0000-7000-8000-0000000000f1';
const offerId = '00000000-0000-7000-8000-0000000000c1';

const KEPT: RevenueSource = {
  key: DEFAULT_SOURCE_KEY,
  label: "Each member's own channels",
  kind: 'kept',
  receiverId: null,
};
const SALES: RevenueSource = {
  key: '00000000-0000-7000-8000-0000000000b2',
  label: 'Course sales',
  kind: 'through_troupe',
  receiverId: null,
};
const TICKETS: RevenueSource = {
  key: '00000000-0000-7000-8000-0000000000b3',
  label: 'Screening tickets',
  kind: 'through_troupe',
  receiverId: null,
};
const ADSENSE: RevenueSource = {
  key: '00000000-0000-7000-8000-0000000000b4',
  label: 'AdSense on the shared upload',
  kind: 'settled_up',
  receiverId: ada,
};

const input: OfferInput = { title: 'The editing course', priceCents: 4_900 };

function draft(changes: Partial<OfferInput> = {}): Offer {
  return newOffer(
    { id: offerId, projectId: project, createdBy: ada },
    { ...input, ...changes },
    { projectStatus: 'forming', at: now },
  );
}

/**
 * A done project whose agreement, in dollars, keeps each member's channels and sells a course,
 * with no terms proposal open.
 */
function done(changes: Partial<ActivationContext> = {}): ActivationContext {
  return {
    projectStatus: 'done',
    agreement: { currency: 'usd', sources: [KEPT, SALES] },
    openTerms: null,
    at: later,
    ...changes,
  };
}

function onSale(changes: Partial<OfferInput> = {}): Offer {
  return activateOffer(draft(changes), done());
}

/** The offer as `OfferService` keeps it once Stripe's product and price are in line with it. */
function synced(offer: Offer): Offer {
  return {
    ...offer,
    stripeProductId: stripeProductIdOf(offer.id),
    stripePriceId: 'price_test_1',
    stripePriceCents: offer.priceCents,
    syncedVersion: offer.version,
  };
}

/** What `run` threw; it fails the test when it threw nothing. */
function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('It was not refused.');
}

function refusal(run: () => unknown): { name: string; code: string } {
  try {
    run();
  } catch (error) {
    if (error instanceof InvalidState || error instanceof Validation) {
      return { name: error.constructor.name, code: error.code };
    }
    throw error;
  }
  throw new Error('It was not refused.');
}

function fieldCodes(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof Validation) {
      expect(error.code).toBe('offer_invalid');
      return error.fieldErrors.map(({ path, code }) => `${path}: ${code}`);
    }
    throw error;
  }
  throw new Error('It was not refused.');
}

describe('parseOffer', () => {
  it('cleans what owners write', () => {
    expect(
      parseOffer({
        title: '  The   editing\tcourse \n',
        description: '  Six lessons.\r\nOne project.  ',
        priceCents: 4_900,
        thankYouUrl: ' https://example.com/course/welcome ',
        sourceKey: SALES.key,
        limit: 40,
      }),
    ).toEqual({
      title: 'The editing course',
      description: 'Six lessons.\nOne project.',
      priceCents: 4_900,
      thankYouUrl: 'https://example.com/course/welcome',
      sourceKey: SALES.key,
      limit: 40,
    });
  });

  it('takes an empty description and landing link as none, and no source as the only one', () => {
    expect(parseOffer({ ...input, description: '  ', thankYouUrl: '' })).toEqual({
      title: 'The editing course',
      description: null,
      priceCents: 4_900,
      thankYouUrl: null,
      sourceKey: null,
      limit: null,
    });
    expect(
      parseOffer({ ...input, description: null, thankYouUrl: null, sourceKey: null, limit: null }),
    ).toEqual(parseOffer(input));
    expect(parseOffer({ ...input, sourceKey: DEFAULT_SOURCE_KEY }).sourceKey).toBe(
      DEFAULT_SOURCE_KEY,
    );
  });

  it('takes prices from $1 to $10,000 in whole cents, and titles up to 120 characters', () => {
    for (const priceCents of [MIN_PRICE_CENTS, 4_999, MAX_PRICE_CENTS]) {
      expect(parseOffer({ ...input, priceCents }).priceCents).toBe(priceCents);
    }
    // Characters as people count them: an emoji is one.
    const title = `${'a'.repeat(119)}🎬`;
    expect(parseOffer({ ...input, title }).title).toBe(title);
    expect(parseOffer({ ...input, description: '🎬'.repeat(2_000) }).description).toHaveLength(
      4_000,
    );
  });

  it('reports every rule broken at once', () => {
    expect(
      fieldCodes(() =>
        parseOffer({
          title: ' \n ',
          description: 'a'.repeat(2_001),
          priceCents: 99,
          thankYouUrl: 'http://example.com/course',
          sourceKey: 'Course sales',
          limit: 0,
        }),
      ),
    ).toEqual([
      'title: title_empty',
      'description: description_too_long',
      'priceCents: price_invalid',
      'thankYouUrl: url_not_https',
      'sourceKey: source_unknown',
      'limit: limit_invalid',
    ]);
    for (const limit of [-1, 2.5, MAX_OFFER_LIMIT + 1, Number.NaN]) {
      expect(fieldCodes(() => parseOffer({ ...input, limit }))).toEqual(['limit: limit_invalid']);
    }
    for (const limit of [1, MAX_OFFER_LIMIT]) {
      expect(parseOffer({ ...input, limit }).limit).toBe(limit);
    }
    expect(fieldCodes(() => parseOffer({ ...input, title: 'a'.repeat(121) }))).toEqual([
      'title: title_too_long',
    ]);
    for (const priceCents of [0, -4_900, 49.5, MAX_PRICE_CENTS + 1, Number.NaN]) {
      expect(fieldCodes(() => parseOffer({ ...input, priceCents }))).toEqual([
        'priceCents: price_invalid',
      ]);
    }
    expect(fieldCodes(() => parseOffer({ ...input, thankYouUrl: 'course/welcome' }))).toEqual([
      'thankYouUrl: url_invalid',
    ]);
  });

  it('says what is wrong in its message when one rule is broken', () => {
    expect(() => parseOffer({ ...input, priceCents: 50 })).toThrow(
      'A price is from 1 to 10,000 units of the currency, in whole cents.',
    );
    expect(() => parseOffer({ ...input, title: '', priceCents: 50 })).toThrow(
      'Some offer fields are not valid.',
    );
  });
});

describe('newOffer', () => {
  it('writes a draft at version 1, with nothing in Stripe yet', () => {
    expect(draft({ description: 'Six lessons.' })).toEqual({
      id: offerId,
      projectId: project,
      status: 'draft',
      title: 'The editing course',
      description: 'Six lessons.',
      priceCents: 4_900,
      thankYouUrl: null,
      sourceKey: null,
      limit: null,
      currency: null,
      activatedAt: null,
      archivedAt: null,
      stripeProductId: null,
      stripePriceId: null,
      stripePriceCents: null,
      syncedVersion: null,
      version: 1,
      createdBy: ada,
      createdAt: now,
      updatedAt: now,
    });
  });

  it('writes drafts before the project is done, and none once it was cancelled', () => {
    for (const projectStatus of ['forming', 'active', 'done'] as const) {
      expect(
        newOffer({ id: offerId, projectId: project, createdBy: ada }, input, {
          projectStatus,
          at: now,
        }).status,
      ).toBe('draft');
    }
    expect(
      refusal(() =>
        newOffer({ id: offerId, projectId: project, createdBy: ada }, input, {
          projectStatus: 'cancelled',
          at: now,
        }),
      ),
    ).toEqual({ name: 'InvalidState', code: 'project_cancelled' });
  });
});

describe('assertRoomForOffer', () => {
  it(`takes up to ${String(MAX_OFFERS)} offers, archived ones included`, () => {
    expect(() => assertRoomForOffer(MAX_OFFERS - 1)).not.toThrow();
    expect(refusal(() => assertRoomForOffer(MAX_OFFERS))).toEqual({
      name: 'InvalidState',
      code: 'too_many_offers',
    });
  });
});

describe('changeOffer', () => {
  const context = { projectStatus: 'done' as const, at: later };

  it('changes what it is given, and bumps the version', () => {
    const changed = changeOffer(
      draft({ description: 'Six lessons.' }),
      { title: 'The full course', description: null, thankYouUrl: 'https://example.com/thanks' },
      context,
    );
    expect(changed).toMatchObject({
      title: 'The full course',
      description: null,
      priceCents: 4_900,
      thankYouUrl: 'https://example.com/thanks',
      version: 2,
      createdAt: now,
      updatedAt: later,
    });
  });

  it('changes the limit on sale too, and a limit below what sold leaves it sold out (#147)', () => {
    const offer = onSale();
    const limited = changeOffer(offer, { limit: 40 }, context);
    expect(limited).toMatchObject({ status: 'active', limit: 40, version: offer.version + 1 });
    expect(changeOffer(limited, { limit: 40 }, context)).toBe(limited);
    expect(changeOffer(limited, { limit: null }, context)).toMatchObject({ limit: null });
    expect(offerLeft(changeOffer(limited, { limit: 2 }, context), { sold: 5, held: 0 })).toBe(0);
  });

  it('gives the same offer back when nothing changes, written as it is stored or not', () => {
    const offer = draft({ description: 'Six lessons.', thankYouUrl: 'https://example.com/a' });
    expect(changeOffer(offer, {}, context)).toBe(offer);
    expect(
      changeOffer(
        offer,
        {
          title: ' The  editing course ',
          description: 'Six lessons.\n',
          priceCents: 4_900,
          thankYouUrl: 'https://example.com/a',
          sourceKey: null,
        },
        context,
      ),
    ).toBe(offer);
  });

  it('changes the price and words of an offer on sale, never its source', () => {
    const offer = onSale();
    expect(changeOffer(offer, { priceCents: 5_900, title: 'Course' }, context)).toMatchObject({
      status: 'active',
      priceCents: 5_900,
      title: 'Course',
      sourceKey: SALES.key,
      currency: 'usd',
      version: offer.version + 1,
    });
    expect(refusal(() => changeOffer(offer, { sourceKey: TICKETS.key }, context))).toEqual({
      name: 'InvalidState',
      code: 'offer_on_sale',
    });
    // Naming the source it counts under already changes nothing.
    expect(changeOffer(offer, { sourceKey: SALES.key }, context)).toBe(offer);
  });

  it('changes the source of an offer off sale', () => {
    const archived = archiveOffer(onSale(), later);
    expect(changeOffer(archived, { sourceKey: TICKETS.key }, context).sourceKey).toBe(TICKETS.key);
    expect(changeOffer(draft(), { sourceKey: TICKETS.key }, context).sourceKey).toBe(TICKETS.key);
  });

  it('refuses a cancelled project, and fields that break the rules', () => {
    expect(
      refusal(() =>
        changeOffer(draft(), { priceCents: 5_900 }, { ...context, projectStatus: 'cancelled' }),
      ),
    ).toEqual({ name: 'InvalidState', code: 'project_cancelled' });
    expect(fieldCodes(() => changeOffer(draft(), { title: '', priceCents: 1 }, context))).toEqual([
      'title: title_empty',
      'priceCents: price_invalid',
    ]);
  });
});

describe('activateOffer', () => {
  it("puts a draft on sale under the agreement's only source paid through Troupe, in its currency", () => {
    expect(activateOffer(draft(), done())).toMatchObject({
      status: 'active',
      sourceKey: SALES.key,
      currency: 'usd',
      activatedAt: later,
      archivedAt: null,
      version: 2,
      updatedAt: later,
    });
  });

  it('takes the source the offer names, when the agreement lists several', () => {
    const agreement = { currency: 'eur' as const, sources: [KEPT, SALES, TICKETS, ADSENSE] };
    expect(activateOffer(draft({ sourceKey: TICKETS.key }), done({ agreement }))).toMatchObject({
      sourceKey: TICKETS.key,
      currency: 'eur',
    });
    expect(refusal(() => activateOffer(draft(), done({ agreement })))).toEqual({
      name: 'InvalidState',
      code: 'sales_source_unclear',
    });
  });

  it('refuses a source the agreement does not pay through Troupe', () => {
    const agreement = { currency: 'usd' as const, sources: [KEPT, ADSENSE] };
    expect(refusal(() => activateOffer(draft(), done({ agreement })))).toEqual({
      name: 'InvalidState',
      code: 'sales_not_agreed',
    });
    for (const sourceKey of [KEPT.key, ADSENSE.key, TICKETS.key]) {
      expect(refusal(() => activateOffer(draft({ sourceKey }), done()))).toEqual({
        name: 'InvalidState',
        code: 'sales_not_agreed',
      });
    }
    expect(refusal(() => activateOffer(draft(), done({ agreement: null })))).toEqual({
      name: 'InvalidState',
      code: 'sales_not_agreed',
    });
  });

  it('goes on sale before the project is done or after, and never in a cancelled one (#144)', () => {
    for (const projectStatus of ['forming', 'active', 'done'] as const) {
      expect(activateOffer(draft(), done({ projectStatus })).status).toBe('active');
    }
    expect(refusal(() => activateOffer(draft(), done({ projectStatus: 'cancelled' })))).toEqual({
      name: 'InvalidState',
      code: 'project_cancelled',
    });
  });

  it('puts an archived offer on sale again in the currency it first took', () => {
    const archived = archiveOffer(onSale(), later);
    const again = activateOffer(archived, done({ at: new Date('2026-12-12') }));
    expect(again).toMatchObject({
      status: 'active',
      currency: 'usd',
      activatedAt: new Date('2026-12-12'),
      archivedAt: null,
      version: archived.version + 1,
    });
  });

  it('refuses to sell in another currency once the terms moved to one', () => {
    const archived = archiveOffer(onSale(), later);
    const agreement = { currency: 'eur' as const, sources: [SALES] };
    expect(refusal(() => activateOffer(archived, done({ agreement })))).toEqual({
      name: 'InvalidState',
      code: 'currency_changed',
    });
  });

  it('waits for an open proposal that would move its currency or its source to be settled', () => {
    const conflicting = [
      { currency: 'eur' as const, sources: [KEPT, SALES] },
      { currency: 'usd' as const, sources: [KEPT] },
      { currency: 'usd' as const, sources: [KEPT, { ...SALES, kind: 'kept' as const }] },
    ];
    for (const openTerms of conflicting) {
      expect(refusal(() => activateOffer(draft(), done({ openTerms })))).toEqual({
        name: 'InvalidState',
        code: 'open_terms_conflict',
      });
    }
    const keeping = { currency: 'usd' as const, sources: [SALES, TICKETS] };
    expect(activateOffer(draft(), done({ openTerms: keeping })).status).toBe('active');
  });

  it('refuses an offer on sale already', () => {
    expect(refusal(() => activateOffer(onSale(), done()))).toEqual({
      name: 'InvalidState',
      code: 'offer_on_sale',
    });
  });
});

describe('salesLock', () => {
  it('holds the terms to the currency and sources of what is on sale, and to nothing else', () => {
    expect(salesLock([])).toBeNull();
    expect(salesLock([draft(), archiveOffer(onSale(), later)])).toBeNull();
    const tickets = activateOffer(draft({ sourceKey: TICKETS.key }), {
      ...done(),
      agreement: { currency: 'usd', sources: [KEPT, SALES, TICKETS] },
    });
    expect(salesLock([onSale(), onSale(), tickets, draft()])).toEqual({
      currency: 'usd',
      sourceKeys: [SALES.key, TICKETS.key],
    });
  });
});

describe('archiveOffer', () => {
  it('takes an offer off the page, a draft too, and refuses one archived already', () => {
    const offer = onSale();
    const archived = archiveOffer(offer, new Date('2026-12-12'));
    expect(archived).toMatchObject({
      status: 'archived',
      archivedAt: new Date('2026-12-12'),
      activatedAt: later,
      currency: 'usd',
      sourceKey: SALES.key,
      version: offer.version + 1,
    });
    expect(archiveOffer(draft(), later).status).toBe('archived');
    expect(refusal(() => archiveOffer(archived, later))).toEqual({
      name: 'InvalidState',
      code: 'offer_archived',
    });
  });
});

describe('syncing with Stripe', () => {
  it('needs a product and price for an offer on sale that changed since they were made', () => {
    expect(needsSync(draft())).toBe(false);
    const offer = onSale();
    expect(needsSync(offer)).toBe(true);
    expect(needsSync(synced(offer))).toBe(false);
    // A new title renames the product; a new price makes a new price.
    const context = { projectStatus: 'done' as const, at: later };
    expect(needsSync(changeOffer(synced(offer), { title: 'Course' }, context))).toBe(true);
    expect(needsSync(changeOffer(synced(offer), { priceCents: 5_900 }, context))).toBe(true);
    // Off the page, nothing is sold, so nothing needs making.
    expect(needsSync(archiveOffer(offer, later))).toBe(false);
    // A price that no longer matches the offer is made again, whatever version it was made at.
    expect(needsSync({ ...synced(offer), stripePriceCents: 4_000 })).toBe(true);
  });

  it('keys the product by the offer, and the price by what it charges', () => {
    expect(stripeProductIdOf(offerId)).toBe(`troupe_offer_${offerId}`);
    const offer = onSale();
    expect(priceKeyOf(offer)).toBe(`offer:${offerId}:price:usd:4900`);
    expect(priceKeyOf({ ...offer, priceCents: 5_900 })).not.toBe(priceKeyOf(offer));
    expect(priceKeyOf(draft())).toBe(`offer:${offerId}:price:none:4900`);
  });
});

describe('pageOffers', () => {
  it('shows the offers on sale, oldest first, and only what buyers need', () => {
    const course = onSale({ description: 'Six lessons.' });
    const presets = { ...onSale({ title: 'Presets', priceCents: 1_500 }), id: 'presets' };
    const archived = { ...archiveOffer(onSale(), later), id: 'archived' };
    const unpublished = { ...draft(), id: 'draft' };
    const tallies = new Map([
      ['presets', { sold: 30, held: 4 }],
      ['archived', { sold: 2, held: 0 }],
    ]);
    const limited = { ...presets, limit: 40 };
    expect(pageOffers([course, archived, unpublished, limited], tallies)).toEqual([
      {
        id: offerId,
        title: 'The editing course',
        description: 'Six lessons.',
        priceCents: 4_900,
        currency: 'usd',
        left: null,
      },
      {
        id: 'presets',
        title: 'Presets',
        description: null,
        priceCents: 1_500,
        currency: 'usd',
        left: 6,
      },
    ]);
  });
});

describe('what is left of an offer (#147)', () => {
  const seats = { title: 'A seat at the table', limit: 40 };

  it('takes what sold and what open Checkouts hold off the limit, never below none', () => {
    expect(offerLeft(seats, { sold: 30, held: 4 })).toBe(6);
    expect(offerLeft(seats, { sold: 38, held: 4 })).toBe(0);
    expect(offerLeft({ limit: null }, { sold: 500, held: 9 })).toBeNull();
    expect(offerView(onSale({ limit: 40 }), { sold: 3, held: 2 })).toMatchObject({
      status: 'active',
      limit: 40,
      sold: 3,
      left: 35,
    });
  });

  it('refuses more than are left, saying how many are', () => {
    expect(() => assertOfferLeft(seats, { sold: 30, held: 4 }, 6)).not.toThrow();
    expect(() =>
      assertOfferLeft({ ...seats, limit: null }, { sold: 9, held: 9 }, 10),
    ).not.toThrow();
    const short = caught(() => assertOfferLeft(seats, { sold: 30, held: 4 }, 7));
    expect(short).toBeInstanceOf(InvalidState);
    expect(short).toMatchObject({
      code: 'sold_out',
      details: { left: 6 },
      message: 'Only 6 of "A seat at the table" are left.',
    });
    expect(caught(() => assertOfferLeft(seats, { sold: 40, held: 0 }, 1))).toMatchObject({
      code: 'sold_out',
      details: { left: 0 },
      message: '"A seat at the table" has sold out.',
    });
  });
});

describe('offerNotFound', () => {
  it('is a 404 that says nothing of why', () => {
    expect(offerNotFound()).toEqual(new NotFound('offer_not_found', 'Offer not found.'));
  });
});

describe('an offer through any changes', () => {
  type Step =
    | { readonly kind: 'change'; readonly patch: Partial<OfferInput> }
    | { readonly kind: 'activate'; readonly projectStatus: ProjectStatus; readonly sources: number }
    | { readonly kind: 'archive' }
    | { readonly kind: 'sync' };

  const patch = fc.record(
    {
      title: fc.constantFrom('Course', 'The editing course', ' Course '),
      description: fc.constantFrom(null, 'Six lessons.'),
      priceCents: fc.constantFrom(1_500, 4_900, 5_900),
      thankYouUrl: fc.constantFrom(null, 'https://example.com/thanks'),
      sourceKey: fc.constantFrom(null, SALES.key, TICKETS.key),
    },
    { requiredKeys: [] },
  );
  const step: fc.Arbitrary<Step> = fc.oneof(
    patch.map((changes) => ({ kind: 'change' as const, patch: changes })),
    fc.record({
      kind: fc.constant('activate' as const),
      projectStatus: fc.constantFrom<ProjectStatus>('active', 'done', 'done', 'cancelled'),
      sources: fc.constantFrom(0, 1, 2),
    }),
    fc.constant({ kind: 'archive' as const }),
    fc.constant({ kind: 'sync' as const }),
  );

  it('keeps its version, status, source and currency consistent', () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 30 }), (steps) => {
        let offer = draft();
        let firstCurrency: string | null = null;
        steps.forEach((next, index) => {
          const at = new Date(now.getTime() + (index + 1) * 60_000);
          const before = offer;
          try {
            if (next.kind === 'change') {
              offer = changeOffer(offer, next.patch, { projectStatus: 'done', at });
            } else if (next.kind === 'activate') {
              const sources = [KEPT, SALES, TICKETS].slice(0, next.sources + 1);
              offer = activateOffer(offer, {
                projectStatus: next.projectStatus,
                agreement: { currency: index % 2 === 0 ? 'usd' : 'eur', sources },
                openTerms: null,
                at,
              });
            } else if (next.kind === 'archive') {
              offer = archiveOffer(offer, at);
            } else if (needsSync(offer)) {
              offer = synced(offer);
            }
          } catch (error) {
            // A refusal leaves the offer as it was.
            expect(error instanceof InvalidState || error instanceof Validation).toBe(true);
            offer = before;
          }
          // Each change is one version on; syncing and nothing changing are none.
          if (offer !== before && next.kind !== 'sync') {
            expect(offer.version).toBe(before.version + 1);
            expect(offer.updatedAt).toEqual(at);
          } else {
            expect(offer.version).toBe(before.version);
          }
          if (offer.status === 'active') {
            // On sale, it counts under a source of the agreement, in a currency.
            expect([SALES.key, TICKETS.key]).toContain(offer.sourceKey);
            expect(offer.currency).not.toBeNull();
            expect(offer.archivedAt).toBeNull();
            if (before.status === 'active') expect(offer.sourceKey).toBe(before.sourceKey);
          }
          if (offer.status === 'archived') expect(offer.archivedAt).not.toBeNull();
          // The currency, once taken, never changes.
          if (firstCurrency === null) firstCurrency = offer.currency;
          expect(offer.currency).toBe(firstCurrency);
          // What sells is in line with Stripe once synced, until it changes again.
          if (next.kind === 'sync') expect(needsSync(offer)).toBe(false);
          expect(() => parseOffer(offer)).not.toThrow();
        });
      }),
    );
  });
});
