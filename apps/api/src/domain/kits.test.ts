import { describe, expect, it } from 'vitest';
import { DomainError, Validation } from './errors.js';
import {
  changeMemberKit,
  checkKitTemplate,
  DEFAULT_KIT_TEXTS,
  defaultKitTemplate,
  emptyMemberKit,
  fillKit,
  type KitTemplateInput,
  MAX_AUTO_DM_KEYWORD_LENGTH,
  MAX_KIT_TEXT_LENGTH,
  MAX_RELEASE_POST_URL_LENGTH,
  memberLink,
  postRelease,
  releaseReminderDue,
  withLink,
} from './kits.js';

const NOW = new Date('2026-12-01T10:00:00.000Z');
const LATER = new Date('2026-12-01T11:00:00.000Z');

/** A template with nothing written: Troupe's texts, and no keyword. */
const BLANK: KitTemplateInput = {
  autoDmKeyword: null,
  dmText: null,
  pitchCaption: null,
  releaseCaption: null,
};

/** The error it threw, or a failure if it did not throw. */
function thrown(work: () => unknown): DomainError {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    return error as DomainError;
  }
  throw new Error('expected it to throw');
}

/** The paths and codes of a validation error's fields. */
function fieldsOf(error: DomainError): [string, string | undefined][] {
  expect(error).toBeInstanceOf(Validation);
  return (error as Validation).fieldErrors.map(({ path, code }) => [path, code]);
}

describe('the kit template', () => {
  it("is Troupe's own words until the owners write theirs, each with the member's link", () => {
    expect(defaultKitTemplate('p1')).toEqual({
      projectId: 'p1',
      autoDmKeyword: null,
      ...DEFAULT_KIT_TEXTS,
      updatedBy: null,
      updatedAt: null,
      version: 1,
    });
    for (const text of Object.values(DEFAULT_KIT_TEXTS)) expect(text).toContain('{link}');
  });

  it("takes the owners' keyword and texts, cleaned, at the next version", () => {
    const template = checkKitTemplate(
      defaultKitTemplate('p1'),
      {
        autoDmKeyword: '  JOIN  ',
        dmText: 'Here it is:\r\n{link}  ',
        pitchCaption: 'Join us: {link}',
        releaseCaption: 'Out now: {link}',
      },
      'ada',
      NOW,
    );

    expect(template).toEqual({
      projectId: 'p1',
      autoDmKeyword: 'JOIN',
      dmText: 'Here it is:\n{link}',
      pitchCaption: 'Join us: {link}',
      releaseCaption: 'Out now: {link}',
      updatedBy: 'ada',
      updatedAt: NOW,
      version: 2,
    });
  });

  it("goes back to Troupe's words for a text left blank, and to no keyword", () => {
    const written = checkKitTemplate(
      defaultKitTemplate('p1'),
      { ...BLANK, autoDmKeyword: 'JOIN', dmText: 'Mine: {link}' },
      'ada',
      NOW,
    );

    const cleared = checkKitTemplate(
      written,
      { ...BLANK, autoDmKeyword: ' ', dmText: ' \n ' },
      'grace',
      LATER,
    );

    expect(cleared).toEqual({
      projectId: 'p1',
      autoDmKeyword: null,
      ...DEFAULT_KIT_TEXTS,
      updatedBy: 'grace',
      updatedAt: LATER,
      version: 3,
    });
  });

  it('takes a keyword of letters and digits in any script, up to the limit', () => {
    for (const keyword of ['Película2', '映画', 'a'.repeat(MAX_AUTO_DM_KEYWORD_LENGTH)]) {
      const template = checkKitTemplate(
        defaultKitTemplate('p1'),
        { ...BLANK, autoDmKeyword: keyword },
        'ada',
        NOW,
      );
      expect(template.autoDmKeyword).toBe(keyword);
    }
  });

  it.each([
    ['JOIN NOW', 'keyword_invalid'],
    ['join-now', 'keyword_invalid'],
    ['#join', 'keyword_invalid'],
    ['🎬', 'keyword_invalid'],
    ['a'.repeat(MAX_AUTO_DM_KEYWORD_LENGTH + 1), 'keyword_too_long'],
  ])('refuses the keyword %j', (keyword, code) => {
    const error = thrown(() =>
      checkKitTemplate(defaultKitTemplate('p1'), { ...BLANK, autoDmKeyword: keyword }, 'ada', NOW),
    );
    expect(error.code).toBe('kit_invalid');
    expect(fieldsOf(error)).toEqual([['autoDmKeyword', code]]);
  });

  it('counts characters as people do, and names every broken rule at once', () => {
    const accepted = checkKitTemplate(
      defaultKitTemplate('p1'),
      { ...BLANK, pitchCaption: '🎬'.repeat(MAX_KIT_TEXT_LENGTH) },
      'ada',
      NOW,
    );
    expect(accepted.pitchCaption).toBe('🎬'.repeat(MAX_KIT_TEXT_LENGTH));

    const error = thrown(() =>
      checkKitTemplate(
        defaultKitTemplate('p1'),
        {
          autoDmKeyword: 'JOIN NOW',
          dmText: 'x'.repeat(MAX_KIT_TEXT_LENGTH + 1),
          pitchCaption: 'x'.repeat(MAX_KIT_TEXT_LENGTH),
          releaseCaption: '🎬'.repeat(MAX_KIT_TEXT_LENGTH + 1),
        },
        'ada',
        NOW,
      ),
    );
    expect(fieldsOf(error)).toEqual([
      ['autoDmKeyword', 'keyword_invalid'],
      ['dmText', 'text_too_long'],
      ['releaseCaption', 'text_too_long'],
    ]);
    expect((error as Validation).fieldErrors[1]?.message).toBe('Keep it to 2200 characters.');
  });
});

describe("a member's kit", () => {
  const kit = emptyMemberKit('p1', 'm1', NOW, 'web');

  it('starts with nothing of its own, and nothing posted', () => {
    expect(kit).toEqual({
      membershipId: 'm1',
      projectId: 'p1',
      dmText: null,
      pitchCaption: null,
      releaseCaption: null,
      releasePostUrl: null,
      releasePostedAt: null,
      via: 'web',
      updatedAt: NOW,
    });
  });

  it("keeps each text the member writes, and goes back to the template's for a blank one", () => {
    const written = changeMemberKit(
      kit,
      { pitchCaption: ' My take: {link} ' },
      'claude_code',
      LATER,
    );
    expect(written).toEqual({
      kit: { ...kit, pitchCaption: 'My take: {link}', via: 'claude_code', updatedAt: LATER },
      changed: ['pitchCaption'],
    });

    const back = changeMemberKit(written.kit, { pitchCaption: '  ', dmText: null }, 'web', LATER);
    expect(back.kit.pitchCaption).toBeNull();
    expect(back.changed).toEqual(['pitchCaption']);
  });

  it('changes nothing, not even how it last changed, when nothing differs', () => {
    const { kit: written } = changeMemberKit(kit, { dmText: 'Hi {link}' }, 'web', NOW);

    expect(changeMemberKit(written, { dmText: 'Hi {link}' }, 'claude_code', LATER)).toEqual({
      kit: written,
      changed: [],
    });
  });

  it('refuses a text over the limit', () => {
    const error = thrown(() =>
      changeMemberKit(kit, { releaseCaption: 'x'.repeat(MAX_KIT_TEXT_LENGTH + 1) }, 'web', NOW),
    );
    expect(error.code).toBe('kit_invalid');
    expect(fieldsOf(error)).toEqual([['releaseCaption', 'text_too_long']]);
  });
});

describe('posting on release day', () => {
  const kit = emptyMemberKit('p1', 'm1', NOW, 'web');

  it('keeps the https link, and when it was first posted there', () => {
    const posted = postRelease(kit, ' https://www.youtube.com/watch?v=part ', 'claude_code', NOW);
    expect(posted).toEqual({
      ...kit,
      releasePostUrl: 'https://www.youtube.com/watch?v=part',
      releasePostedAt: NOW,
      via: 'claude_code',
    });

    const again = postRelease(posted, 'https://www.youtube.com/watch?v=part', 'web', LATER);
    expect(again.releasePostedAt).toEqual(NOW);
    const moved = postRelease(posted, 'https://www.tiktok.com/@ada/video/1', 'web', LATER);
    expect(moved).toMatchObject({
      releasePostUrl: 'https://www.tiktok.com/@ada/video/1',
      releasePostedAt: LATER,
      via: 'web',
    });
  });

  it.each([
    ['http://example.com/part', 'url_not_https'],
    ['my channel', 'url_invalid'],
    ['javascript:alert(1)', 'url_not_https'],
    [`https://example.com/${'a'.repeat(MAX_RELEASE_POST_URL_LENGTH)}`, 'url_too_long'],
  ])('refuses %j', (url, code) => {
    const error = thrown(() => postRelease(kit, url, 'web', NOW));
    expect(error.code).toBe('release_post_invalid');
    expect(fieldsOf(error)).toEqual([['url', code]]);
  });
});

describe("a member's link", () => {
  it('is the page link with their referral code, once the page has a link', () => {
    expect(memberLink('https://troupe.example', 'tok', 'grace7')).toBe(
      'https://troupe.example/p/tok?ref=grace7',
    );
    expect(memberLink('https://troupe.example', null, 'grace7')).toBeNull();
  });

  it('goes wherever a text says {link}, and leaves {link} while there is none', () => {
    expect(withLink('Here: {link}, and again {link}', 'L')).toBe('Here: L, and again L');
    expect(withLink('Here: {link}', null)).toBe('Here: {link}');
  });
});

describe('the kit a member reads', () => {
  it("has each text theirs or the template's, with their link in it", () => {
    const template = checkKitTemplate(
      defaultKitTemplate('p1'),
      { ...BLANK, autoDmKeyword: 'JOIN', dmText: 'DM {link}', pitchCaption: 'Pitch {link}' },
      'ada',
      NOW,
    );
    const { kit } = changeMemberKit(
      emptyMemberKit('p1', 'm1', NOW, 'web'),
      { pitchCaption: 'My pitch {link}' },
      'web',
      NOW,
    );

    expect(fillKit(template, kit, 'L', 'open')).toEqual({
      autoDmKeyword: 'JOIN',
      link: 'L',
      pageStatus: 'open',
      texts: {
        dmText: { text: 'DM L', written: 'DM {link}', own: false },
        pitchCaption: { text: 'My pitch L', written: 'My pitch {link}', own: true },
        releaseCaption: {
          text: withLink(DEFAULT_KIT_TEXTS.releaseCaption, 'L'),
          written: DEFAULT_KIT_TEXTS.releaseCaption,
          own: false,
        },
      },
    });
    expect(fillKit(template, null, null, 'draft')).toMatchObject({
      link: null,
      pageStatus: 'draft',
      texts: { dmText: { text: 'DM {link}', written: 'DM {link}', own: false } },
    });
  });
});

describe('release day', () => {
  it("is due on the release date in the project's time zone, from 9:00 to midnight", () => {
    // Toronto is 5 hours behind UTC in December.
    const due = (at: string, timezone = 'America/Toronto') =>
      releaseReminderDue(new Date(at), timezone, '2026-12-10');

    expect(due('2026-12-10T13:59:00.000Z')).toBe(false);
    expect(due('2026-12-10T14:00:00.000Z')).toBe(true);
    expect(due('2026-12-11T04:59:00.000Z')).toBe(true);
    expect(due('2026-12-11T05:00:00.000Z')).toBe(false);
    expect(due('2026-12-10T14:00:00.000Z', 'Not/AZone')).toBe(false);
  });
});
