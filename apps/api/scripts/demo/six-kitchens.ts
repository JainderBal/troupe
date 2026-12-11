/**
 * "Six Kitchens, One Night", the demo project (#153): its eight people, pitch, roles, terms,
 * board, chat, campaign and tickets, as the prototype and the launch video show them. Dates
 * follow the day the seed runs, so the board always reads as this week's.
 */
import type { paths } from '@troupe/client';

/** A calendar day, `YYYY-MM-DD`. */
export type Day = string;

/** A request's JSON body, as the API's description gives it. */
type JsonBody<Operation> = Operation extends { requestBody?: infer Body }
  ? NonNullable<Body> extends { content: { 'application/json': infer Json } }
    ? Json
    : never
  : never;

type NewRole = JsonBody<paths['/api/v1/projects/{projectId}/roles']['post']>;
type NewCampaign = JsonBody<paths['/api/v1/projects/{projectId}/campaign']['post']>;
type NewOffer = JsonBody<paths['/api/v1/projects/{projectId}/offers']['post']>;
type NewProject = JsonBody<paths['/api/v1/projects']['post']>;

/** The project's time zone: Maya's, in Toronto. */
export const TIMEZONE = 'America/Toronto';

export const TITLE = 'Six Kitchens, One Night';

export type Person = 'maya' | 'theo' | 'ana' | 'kofi' | 'jonah' | 'lucia' | 'priya' | 'ines';

/** Everyone, Maya first: the order they set up their profiles and agree the terms in. */
export const EVERYONE: readonly Person[] = [
  'maya',
  'theo',
  'ana',
  'kofi',
  'jonah',
  'lucia',
  'priya',
  'ines',
];

export interface Profile {
  readonly name: string;
  readonly handle: string;
  readonly bio: string;
  readonly niches: readonly string[];
  readonly timezone: string;
}

/** Each person's profile. Their development sign-in is their key here, as in `X-Dev-User: maya`. */
export const PEOPLE: Readonly<Record<Person, Profile>> = {
  maya: {
    name: 'Maya Okafor',
    handle: 'mayacooks',
    bio: 'Organizer and home cook in Toronto.',
    niches: ['cooking', 'food film'],
    timezone: 'America/Toronto',
  },
  theo: {
    name: 'Theo Lindqvist',
    handle: 'theocuts',
    bio: 'Editor in Stockholm. Vertical first.',
    niches: ['editing', 'film'],
    timezone: 'Europe/Stockholm',
  },
  ana: {
    name: 'Ana Ribeiro',
    handle: 'ana.draws',
    bio: 'Illustrator in Porto: kitchens and food, in ink and watercolour.',
    niches: ['illustration', 'books'],
    timezone: 'Europe/Lisbon',
  },
  kofi: {
    name: 'Kofi Mensah',
    handle: 'kofikitchen',
    bio: 'Home cook in Accra.',
    niches: ['cooking'],
    timezone: 'Africa/Accra',
  },
  jonah: {
    name: 'Jonah Weiss',
    handle: 'jonahbakes',
    bio: 'Home baker in Berlin.',
    niches: ['baking'],
    timezone: 'Europe/Berlin',
  },
  lucia: {
    name: 'Lucía Ortega',
    handle: 'lucia.cocina',
    bio: 'Home cook in Mexico City.',
    niches: ['cooking', 'translation'],
    timezone: 'America/Mexico_City',
  },
  priya: {
    name: 'Priya Raman',
    handle: 'priyaeats',
    bio: 'Home cook in Singapore.',
    niches: ['cooking'],
    timezone: 'Asia/Singapore',
  },
  ines: {
    name: 'Inês Costa',
    handle: 'inescooks',
    bio: 'Home cook in Lisbon.',
    niches: ['cooking'],
    timezone: 'Europe/Lisbon',
  },
};

export interface DemoCalendar {
  /** The day the seed runs, in Toronto. */
  readonly today: Day;
  /** The night everyone cooks: the first Saturday at least nine days away. */
  readonly night: Day;
  /** Release day, eight weeks and a day after the night. */
  readonly release: Day;
  /** The cook-along the tickets are for, twenty days after release. */
  readonly cookAlong: Day;
  /** When the campaign ends: `campaignDays` from now, on the next hour, with five minutes spare. */
  readonly deadline: Date;
}

const HOUR_MS = 60 * 60_000;

/** The day it is at `at` in `timeZone`. */
export function dayIn(at: Date, timeZone: string): Day {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

export function addDays(day: Day, days: number): Day {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** A day in words, such as "Saturday, December 19". */
export function spoken(day: Day, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(
    new Date(`${day}T00:00:00Z`),
  );
}

export function demoCalendar(now: Date, campaignDays: number): DemoCalendar {
  const today = dayIn(now, TIMEZONE);
  const earliest = addDays(today, 9);
  const saturday = 6;
  const night = addDays(
    earliest,
    (saturday - new Date(`${earliest}T00:00:00Z`).getUTCDay() + 7) % 7,
  );
  const release = addDays(night, 57);
  const end = now.getTime() + campaignDays * 24 * HOUR_MS + 5 * 60_000;
  return {
    today,
    night,
    release,
    cookAlong: addDays(release, 20),
    deadline: new Date(Math.ceil(end / HOUR_MS) * HOUR_MS),
  };
}

export function pitch(calendar: DemoCalendar): NewProject {
  const night = spoken(calendar.night, { weekday: 'long', month: 'long', day: 'numeric' });
  return {
    title: TITLE,
    description: [
      'Six home cooks in six cities cook one dish each on the same night, at the same minute. We film all of it, then turn it into a short film and a cookbook that every one of us posts on release day.',
      '',
      '## What we’ll make',
      '',
      '- A 60-second trailer and a 6-minute film of the night',
      '- A 40-page cookbook with all six recipes, illustrated',
      '- Each cook’s own clip, posted on their own channel',
      '',
      '## The night',
      '',
      `${night} at 7 PM in Toronto, the same minute in every kitchen: late at night in Lisbon and Berlin, and breakfast time in Singapore.`,
      '',
      '## How the money works',
      '',
      'Every role says what it pays. Shares come out of what the film and the cookbook earn, and everyone agrees the split before any work starts. Nothing is paid up front and nobody pays to join.',
    ].join('\n'),
    pitchVideoUrl: 'https://www.youtube.com/watch?v=sixkitchens',
    plan: [
      'Everyone films on their own phone: vertical, 4K at 60 fps if it can, with the shared clock in the corner.',
      'The run sheet in T-11 says who starts when. Footage goes on the shared drive the same night.',
      'Theo cuts the trailer first, then the film. Ana draws the cookbook, and Lucía translates the recipes.',
    ].join('\n'),
    timezone: TIMEZONE,
  };
}

export type RoleKey = 'cook' | 'editor' | 'illustrator' | 'camera' | 'tester';

export interface DemoRole {
  readonly key: RoleKey;
  readonly body: NewRole;
}

/** The roles on the page, in order. What they pay is what the terms pay the people picked. */
export const ROLES: readonly DemoRole[] = [
  {
    key: 'cook',
    body: {
      title: 'Home cook',
      description:
        'Cook one dish from your city in your own kitchen on the night, starting at 7 PM Toronto time, and film it on your phone. Then post your own clip on release day.',
      pay: { kind: 'share', bps: 700 },
      slots: 5,
      adultsOnly: true,
      videoRequired: true,
      questions: [
        'Which dish would you cook, and why that one?',
        'Can you cook and film at the same time, or will someone hold the phone?',
      ],
    },
  },
  {
    key: 'editor',
    body: {
      title: 'Editor',
      description:
        'Cut a 60-second trailer and a 6-minute film from six kitchens of footage. Vertical first.',
      pay: { kind: 'fixed', cents: 60_000, currency: 'cad' },
      slots: 1,
      adultsOnly: true,
      videoRequired: true,
      questions: ['Link one edit you’re proud of.'],
    },
  },
  {
    key: 'illustrator',
    body: {
      title: 'Illustrator',
      description: 'Draw the cookbook’s cover, six chapter openers and a card for each city.',
      pay: { kind: 'share', bps: 1_000 },
      slots: 1,
      adultsOnly: true,
      videoRequired: false,
      questions: ['Link your portfolio.'],
    },
  },
  {
    key: 'camera',
    body: {
      title: 'Camera help in Toronto',
      description: 'Hold the second camera in Maya’s kitchen for three hours on the night.',
      pay: { kind: 'fixed', cents: 15_000, currency: 'cad' },
      slots: 1,
      adultsOnly: true,
      videoRequired: false,
      inPerson: true,
      location: 'Toronto, Ontario',
    },
  },
  {
    key: 'tester',
    body: {
      title: 'Recipe tester',
      description:
        'Cook one recipe from the book before it’s printed and tell us what was unclear. You’re named in the book.',
      pay: { kind: 'credit' },
      slots: 2,
      adultsOnly: false,
      videoRequired: false,
      questions: ['Which recipe would you test?'],
    },
  },
];

export interface Applicant {
  readonly person: Person;
  readonly role: RoleKey;
  readonly videoUrl: string | null;
  readonly answers: readonly string[];
}

/** Who applies, in order, and what they send. Maya picks them all. */
export const APPLICANTS: readonly Applicant[] = [
  {
    person: 'theo',
    role: 'editor',
    videoUrl: 'https://www.youtube.com/shorts/theocuts-hello',
    answers: [
      'A 60-second vertical cut of a night ferry across Stockholm, six cameras on one clock: https://vimeo.com/theocuts/night-ferry',
    ],
  },
  {
    person: 'ana',
    role: 'illustrator',
    videoUrl: null,
    answers: ['https://www.behance.net/anaribeiro, mostly kitchens and food.'],
  },
  {
    person: 'kofi',
    role: 'cook',
    videoUrl: 'https://www.youtube.com/shorts/kofikitchen-jollof',
    answers: [
      'Jollof rice the way my grandmother made it in Kumasi, smoky at the bottom of the pot.',
      'My brother holds the phone, and a tripod takes the wide shot.',
    ],
  },
  {
    person: 'jonah',
    role: 'cook',
    videoUrl: 'https://www.youtube.com/shorts/jonahbakes-rye',
    answers: [
      'A rye sourdough. It rises for a day, so mine starts the night before everyone else’s.',
      'A tripod over the counter, and my flatmate for the close-ups.',
    ],
  },
  {
    person: 'lucia',
    role: 'cook',
    videoUrl: 'https://www.youtube.com/shorts/luciacocina-mole',
    answers: [
      'Mole poblano. It takes all day, and my whole family argues about it.',
      'My sister films. She shot my cousin’s wedding.',
    ],
  },
  {
    person: 'priya',
    role: 'cook',
    videoUrl: 'https://www.youtube.com/shorts/priyaeats-kaya',
    answers: [
      'Kaya toast with soft eggs. It’s morning in Singapore, so somebody should cook breakfast.',
      'A tripod by the window, for the morning light.',
    ],
  },
  {
    person: 'ines',
    role: 'cook',
    videoUrl: 'https://www.youtube.com/shorts/inescooks-caldo',
    answers: [
      'Caldo verde, which half of Lisbon makes at midnight anyway.',
      'I film it myself, on a clamp over the stove.',
    ],
  },
];

/** The terms' currency, Canadian dollars: Maya's, and the editor's fixed pay. */
export const CURRENCY = 'cad';

export type SplitPay =
  | { readonly kind: 'share'; readonly bps: number }
  | { readonly kind: 'fixed'; readonly cents: number };

/** The split everyone agrees: nothing kept back for costs, which members chip in for as they come. */
export const SPLIT: readonly { readonly person: Person; readonly pay: SplitPay }[] = [
  { person: 'maya', pay: { kind: 'share', bps: 5_500 } },
  { person: 'theo', pay: { kind: 'fixed', cents: 60_000 } },
  { person: 'ana', pay: { kind: 'share', bps: 1_000 } },
  { person: 'kofi', pay: { kind: 'share', bps: 700 } },
  { person: 'jonah', pay: { kind: 'share', bps: 700 } },
  { person: 'lucia', pay: { kind: 'share', bps: 700 } },
  { person: 'priya', pay: { kind: 'share', bps: 700 } },
  { person: 'ines', pay: { kind: 'share', bps: 700 } },
];

export const TERMS_NOTES =
  'Everyone cooks and films their own kitchen on the night, on their own phone, and posts their own clip on release day. When something has to be bought, the team chips in for it, and chipping in never changes anyone’s cut.';

/** Where the money comes from. The film's upload lands with Maya, who settles it up. */
export function sources(maya: string) {
  return [
    { key: 'own_channels', label: 'Each member’s own channels', kind: 'kept' as const },
    {
      label: 'Backing, tickets and the cookbook, through Troupe',
      kind: 'through_troupe' as const,
    },
    {
      label: 'The film’s upload on Maya’s YouTube channel',
      kind: 'settled_up' as const,
      receiverId: maya,
    },
  ];
}

/** Deliverables the board's tasks work towards. */
export type DeliverableTag = 'run_sheet' | 'trailer' | 'film' | 'cookbook' | 'translations';

export interface DemoDeliverable {
  readonly person: Person;
  readonly description: string;
  readonly dueDate: Day;
  readonly tag?: DeliverableTag;
}

export function deliverables(calendar: DemoCalendar): readonly DemoDeliverable[] {
  const { today, night, release } = calendar;
  const dish = (person: Person, city: string): DemoDeliverable => ({
    person,
    description: `${city}’s dish, cooked and filmed on the night`,
    dueDate: night,
  });
  return [
    {
      person: 'maya',
      description: 'Run sheet for the night',
      dueDate: addDays(night, -2),
      tag: 'run_sheet',
    },
    dish('maya', 'Toronto'),
    {
      person: 'theo',
      description: 'Trailer, 60 s vertical',
      dueDate: addDays(today, 2),
      tag: 'trailer',
    },
    {
      person: 'theo',
      description: 'Film of the night, 6 min',
      dueDate: addDays(night, 42),
      tag: 'film',
    },
    {
      person: 'ana',
      description: 'Cookbook, 40 pages, illustrated',
      dueDate: addDays(night, 42),
      tag: 'cookbook',
    },
    { person: 'ana', description: 'Six city cards for the trailer', dueDate: addDays(today, 1) },
    dish('kofi', 'Accra'),
    dish('jonah', 'Berlin'),
    dish('lucia', 'Mexico City'),
    {
      person: 'lucia',
      description: 'The recipes in Spanish and Portuguese',
      dueDate: addDays(today, 7),
      tag: 'translations',
    },
    dish('priya', 'Singapore'),
    dish('ines', 'Lisbon'),
    ...EVERYONE.map((person) => ({
      person,
      description: 'Own clip of the night, posted on release day',
      dueDate: release,
    })),
  ];
}

export interface DemoTask {
  /** Who adds it. Only they may propose a cost on it, as Theo's Claude Code does on T-12. */
  readonly by: Person;
  readonly title: string;
  readonly description?: string;
  readonly kind: 'work' | 'ops';
  readonly assignee: Person | null;
  readonly due: Day | null;
  readonly status: 'todo' | 'in_progress' | 'blocked' | 'done';
  readonly priority: 'low' | 'normal' | 'high' | 'urgent';
  readonly deliverable?: DeliverableTag;
  readonly requiresReview: boolean;
  readonly blockedReason?: string;
  /** Only an ops task has a checklist. */
  readonly checklist?: readonly string[];
}

export const TRAILER = 'Cut the 60-second trailer';

/** The board, T-1 to T-21 in the order they are added: T-12 is the trailer, Theo's own. */
export function board(calendar: DemoCalendar): readonly DemoTask[] {
  const { today, night } = calendar;
  const done = (by: Person, title: string, kind: 'work' | 'ops', daysAgo: number): DemoTask => ({
    by,
    title,
    kind,
    assignee: by,
    due: addDays(today, -daysAgo),
    status: 'done',
    priority: 'normal',
    requiresReview: false,
  });
  return [
    done('maya', 'Write the pitch and the roles', 'work', 14),
    done('maya', 'Post the pitch with the link in bio', 'ops', 13),
    done('maya', 'Pick the six dishes', 'work', 7),
    done('theo', 'Agree how everyone films: vertical, 4K, 60 fps', 'work', 6),
    done('kofi', 'Test shoot in every kitchen', 'ops', 1),
    done('ana', 'Sketch all six kitchens', 'work', 5),
    done('ana', 'Draw the cookbook cover', 'work', 3),
    done('maya', 'Write the six recipes in English', 'work', 2),
    {
      by: 'ana',
      title: 'Lay out the first 12 cookbook pages',
      kind: 'work',
      assignee: 'ana',
      due: addDays(today, 5),
      status: 'in_progress',
      priority: 'normal',
      deliverable: 'cookbook',
      requiresReview: true,
    },
    done('kofi', 'Set up the shared footage drive', 'ops', 4),
    {
      by: 'maya',
      title: 'Write the run sheet for the night',
      kind: 'work',
      assignee: 'maya',
      due: addDays(today, 1),
      status: 'in_progress',
      priority: 'high',
      deliverable: 'run_sheet',
      requiresReview: false,
    },
    {
      by: 'theo',
      title: TRAILER,
      description: [
        'A 60-second vertical trailer of the night, cut from the test footage of all six kitchens. It should feel like one night moving across the time zones.',
        '',
        '- Start in Toronto at 7 PM, then switch kitchens every 8 to 10 seconds.',
        '- Keep the shared clock in the bottom corner of every shot.',
        '- Leave 1.5 seconds at each switch for Ana’s city cards.',
        '- Music comes from T-16.',
        '',
        'The footage is on the shared drive (T-10).',
      ].join('\n'),
      kind: 'work',
      assignee: 'theo',
      due: addDays(today, 2),
      status: 'in_progress',
      priority: 'high',
      deliverable: 'trailer',
      requiresReview: true,
    },
    {
      by: 'maya',
      title: 'Translate the recipes into Spanish and Portuguese',
      kind: 'work',
      assignee: 'lucia',
      due: addDays(today, 7),
      status: 'todo',
      priority: 'normal',
      deliverable: 'translations',
      requiresReview: false,
    },
    {
      by: 'maya',
      title: 'Book the Toronto kitchen',
      kind: 'ops',
      assignee: 'maya',
      due: today,
      status: 'blocked',
      priority: 'urgent',
      requiresReview: false,
      blockedReason: 'Waiting on the venue to confirm the night',
    },
    {
      by: 'maya',
      title: 'Record Jonah’s voice-over in German',
      kind: 'work',
      assignee: 'jonah',
      due: null,
      status: 'todo',
      priority: 'low',
      requiresReview: false,
    },
    {
      by: 'theo',
      title: 'Find music for the trailer',
      kind: 'work',
      assignee: null,
      due: addDays(today, 2),
      status: 'todo',
      priority: 'normal',
      requiresReview: false,
    },
    {
      by: 'priya',
      title: 'Shot list for Singapore’s morning light',
      kind: 'work',
      assignee: 'priya',
      due: addDays(today, 5),
      status: 'todo',
      priority: 'normal',
      requiresReview: false,
    },
    {
      by: 'kofi',
      title: 'Buy backup SD cards for Accra',
      kind: 'ops',
      assignee: 'kofi',
      due: today,
      status: 'todo',
      priority: 'normal',
      requiresReview: false,
    },
    {
      by: 'theo',
      title: 'Cut the 6-minute film of the night',
      kind: 'work',
      assignee: 'theo',
      due: addDays(night, 42),
      status: 'todo',
      priority: 'normal',
      deliverable: 'film',
      requiresReview: true,
    },
    {
      by: 'maya',
      title: 'The night: everyone starts at 7 PM Toronto',
      kind: 'ops',
      assignee: 'maya',
      due: night,
      status: 'todo',
      priority: 'urgent',
      requiresReview: false,
      checklist: [
        'Every kitchen confirms its start time',
        'Phones charged, on tripods, filming vertical',
        'The shared clock on every screen',
        'A call open between all six kitchens',
        'Footage on the shared drive the same night',
      ],
    },
    {
      by: 'maya',
      title: 'Write the release-day captions',
      kind: 'work',
      assignee: null,
      due: null,
      status: 'todo',
      priority: 'normal',
      requiresReview: false,
    },
  ];
}

export interface DemoMessage {
  readonly who: Person;
  readonly body: string;
}

/** The group chat, as the team talked yesterday and this morning. */
export const GROUP_CHAT: readonly DemoMessage[] = [
  {
    who: 'kofi',
    body: 'Test shoot in Accra is done. The steam off the jollof looks unreal at 60 fps.',
  },
  {
    who: 'jonah',
    body: 'Berlin’s oven is tiny, so my bread has to go in at 6:40 instead of 7. Is that ok?',
  },
  { who: 'maya', body: 'Totally fine. @theocuts can you allow for that in the trailer timing?' },
  { who: 'theo', body: 'Yes, noted in T-12.' },
  { who: 'maya', body: 'Has anyone found music yet? T-16 is still open.' },
  { who: 'lucia', body: 'My cousin makes beats. I’ll ask him tonight.' },
];

/** T-12's thread, up to where Theo's Claude Code takes over. */
export const TRAILER_THREAD: readonly DemoMessage[] = [
  {
    who: 'maya',
    body: 'Test footage from all six kitchens is on the drive. The trailer should feel like one night moving across the time zones. 60 seconds, vertical.',
  },
  {
    who: 'theo',
    body: 'On it. My Claude Code will do the boring part first: syncing the six clips to one clock.',
  },
  { who: 'ana', body: 'Can I add city cards? One hand-drawn card per kitchen, 1.5 s each.' },
  { who: 'theo', body: 'Yes please, @ana.draws. I’ll leave a gap at each switch.' },
];

/** All or nothing: CA$1,500 by the deadline. */
export function campaign(calendar: DemoCalendar): NewCampaign {
  return {
    goalCents: 150_000,
    deadline: calendar.deadline.toISOString(),
    rewards: [
      {
        title: 'Your name in the credits',
        description: 'Your name rolls at the end of the film, with everyone who backed it.',
        minimumCents: 1_000,
      },
      {
        title: 'The film a week early',
        description:
          'A private link to the 6-minute film a week before release day, and your name in the credits.',
        minimumCents: 2_500,
      },
      {
        title: 'Your recipe in the cookbook',
        description:
          'Send us your family’s recipe, and Ana draws it onto a page at the back of the cookbook.',
        minimumCents: 15_000,
        limit: 10,
      },
    ],
  };
}

export interface DemoOffer {
  readonly body: NewOffer;
  /** Put on sale by the seed; the others stay drafts. */
  readonly onSale: boolean;
}

/** The cook-along's tickets go on sale; the cookbook waits until it's drawn. */
export function offers(calendar: DemoCalendar): readonly DemoOffer[] {
  return [
    {
      body: {
        title: `Cook-along night, ${spoken(calendar.cookAlong, { month: 'long', day: 'numeric' })}`,
        description:
          'Cook Kofi’s jollof with all six of us, live on Zoom. The link comes by email.',
        priceCents: 3_500,
        limit: 60,
      },
      onSale: true,
    },
    {
      body: {
        title: 'The cookbook',
        description:
          'All six recipes from the night in a 40-page PDF, with Ana’s drawings of every kitchen and the recipes in English, Spanish and Portuguese.',
        priceCents: 2_400,
      },
      onSale: false,
    },
  ];
}
