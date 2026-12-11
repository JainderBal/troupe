/**
 * Builds the demo project, "Six Kitchens, One Night", in a Troupe API that takes development
 * sign-in (#153):
 *
 *   corepack pnpm seed:demo [--api http://localhost:4000] [--until terms] [--campaign-days 3]
 *
 * It plays eight people through the API, the way the project would really come together: Maya
 * pitches it and posts its roles, Theo, Ana and five home cooks apply through its page and she
 * picks them, everyone agrees the terms, the board fills up with Theo's T-12 among it, and Maya
 * launches the campaign and puts the cook-along's tickets on sale. Each step looks at what is there
 * first, so a second run carries on where the first stopped and changes nothing once it is all
 * there. `--until terms` stops when only Theo has yet to agree, so his Agree can be filmed.
 *
 * The API must run with `AUTH_MODE=dev`, the default outside production, and with Stripe's test
 * key for the campaign and the tickets. The seed never makes payout accounts: each person sets up
 * their own in onboarding.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createTroupeClient, type components, type TroupeClient } from '@troupe/client';
import { DEV_USER_HEADER } from '../src/ports/identity.js';
import {
  APPLICANTS,
  CURRENCY,
  EVERYONE,
  GROUP_CHAT,
  PEOPLE,
  ROLES,
  SPLIT,
  TERMS_NOTES,
  TITLE,
  TRAILER,
  TRAILER_THREAD,
  board,
  campaign,
  deliverables,
  demoCalendar,
  offers,
  pitch,
  sources,
  type DemoCalendar,
  type DemoMessage,
  type Person,
} from './demo/six-kitchens.js';

type Schemas = components['schemas'];
type Project = Schemas['Project'];
type Proposal = Schemas['TermsProposal'];

export interface SeedOptions {
  /** The API's origin, such as `http://localhost:4000`. */
  readonly baseUrl: string;
  /** Custom fetch, for tests. */
  readonly fetch?: typeof globalThis.fetch;
  /** The time on the API's clock, which the board's dates and the deadline count from. */
  readonly now: Date;
  /** Stop once the terms wait on Theo alone. */
  readonly until?: 'terms';
  /** How long the campaign runs, 1 to 60 days. */
  readonly campaignDays: number;
  /** Where to say what each step did. */
  readonly log?: (line: string) => void;
}

export interface DemoSeed {
  readonly projectId: string;
  /** The project page's link, on the web app. */
  readonly pageUrl: string;
  /** Each person's user id. */
  readonly users: Readonly<Record<Person, string>>;
  /** Where it stopped: `terms` when the terms still wait on Theo, or null once it all is there. */
  readonly stoppedAt: 'terms' | null;
}

/** A request the API refused: the message says which step it was, and what the API answered. */
export class SeedFailed extends Error {}

interface Answer<T> {
  readonly data?: T;
  readonly error?: unknown;
  readonly response: Response;
}

function refusal(response: Response, error: unknown): string {
  const problem: Partial<Schemas['Problem']> =
    typeof error === 'object' && error !== null ? error : {};
  const fields = (problem.errors ?? []).map(
    (field: { path?: string; code?: string }) => `${field.path ?? '?'} ${field.code ?? '?'}`,
  );
  return [
    String(response.status),
    problem.code,
    problem.detail,
    fields.length > 0 ? `(${fields.join(', ')})` : undefined,
  ]
    .filter((part) => part !== undefined && part !== '')
    .join(' ');
}

/** The answer's body, or `SeedFailed` saying what the API answered to `what`. */
function ok<T>(what: string, answer: Answer<T>): T {
  const { data, response } = answer;
  if (response.ok && data !== undefined) return data;
  throw new SeedFailed(`${what}: ${refusal(response, answer.error)}`);
}

function etag(version: number): string {
  return `"${String(version)}"`;
}

function nameOf(person: Person): string {
  return PEOPLE[person].name.split(' ')[0] ?? person;
}

function byPerson<T>(make: (person: Person) => T): Record<Person, T> {
  return {
    maya: make('maya'),
    theo: make('theo'),
    ana: make('ana'),
    kofi: make('kofi'),
    jonah: make('jonah'),
    lucia: make('lucia'),
    priya: make('priya'),
    ines: make('ines'),
  };
}

/** A client per person, signed in with their development sign-in. */
function clientsFor(options: SeedOptions): Record<Person, TroupeClient> {
  return byPerson((person) => {
    const client = createTroupeClient({
      baseUrl: options.baseUrl,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    client.use({
      onRequest({ request }) {
        request.headers.set(DEV_USER_HEADER, person);
        return request;
      },
    });
    return client;
  });
}

type Clients = Record<Person, TroupeClient>;
type Users = Readonly<Record<Person, string>>;

class Seeder {
  readonly #api: Clients;
  readonly #calendar: DemoCalendar;
  readonly #log: (line: string) => void;

  constructor(api: Clients, calendar: DemoCalendar, log: (line: string) => void) {
    this.#api = api;
    this.#calendar = calendar;
    this.#log = log;
  }

  /** Signs each person in, which makes their account on first use, and sets up their profile. */
  async people(): Promise<Users> {
    const ids = new Map<Person, string>();
    let changed = 0;
    for (const person of EVERYONE) {
      const api = this.#api[person];
      const me = ok(`Signing in as ${person}`, await api.GET('/api/v1/me'));
      const want = PEOPLE[person];
      const same =
        me.displayName === want.name &&
        me.handle === want.handle &&
        me.bio === want.bio &&
        me.timezone === want.timezone &&
        me.niches.join('\n') === want.niches.join('\n');
      if (!same) {
        ok(
          `Setting up ${nameOf(person)}’s profile`,
          await api.PATCH('/api/v1/me/profile', {
            params: { header: { 'if-match': etag(me.version) } },
            body: {
              displayName: want.name,
              handle: want.handle,
              bio: want.bio,
              niches: [...want.niches],
              timezone: want.timezone,
            },
          }),
        );
        changed += 1;
      }
      ids.set(person, me.id);
    }
    this.#log(`People: ${changed > 0 ? `${String(changed)} profiles set up` : 'all there'}`);
    return byPerson((person) => {
      const id = ids.get(person);
      if (id === undefined) throw new SeedFailed(`No account for ${person}`);
      return id;
    });
  }

  /** Maya's project: the one she made before, or a new one with its pitch. */
  async project(users: Users): Promise<Project> {
    const maya = this.#api.maya;
    let cursor: string | undefined;
    do {
      const page = ok(
        'Listing Maya’s projects',
        await maya.GET('/api/v1/projects', {
          params: { query: { limit: 100, ...(cursor === undefined ? {} : { cursor }) } },
        }),
      );
      const found = page.items.find(
        (project) => project.title === TITLE && project.createdBy === users.maya,
      );
      if (found) {
        this.#log(`Project: ${TITLE} is there`);
        return found;
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    const made = ok(
      'Pitching the project',
      await maya.POST('/api/v1/projects', { body: pitch(this.#calendar) }),
    );
    this.#log(`Project: Maya pitched ${TITLE}`);
    return made;
  }

  /** The roles on the page, posted by Maya if they aren't there: their ids by key. */
  async roles(projectId: string): Promise<Map<string, string>> {
    const maya = this.#api.maya;
    const params = { path: { projectId } };
    const there = ok(
      'Reading the roles',
      await maya.GET('/api/v1/projects/{projectId}/roles', { params }),
    );
    const ids = new Map<string, string>();
    let posted = 0;
    for (const role of ROLES) {
      let found = there.items.find((item) => item.title === role.body.title);
      if (!found) {
        found = ok(
          `Posting the ${role.body.title} role`,
          await maya.POST('/api/v1/projects/{projectId}/roles', { params, body: role.body }),
        );
        posted += 1;
      }
      ids.set(role.key, found.id);
    }
    this.#log(`Roles: ${posted > 0 ? `${String(posted)} posted` : 'all there'}`);
    return ids;
  }

  /** The project page, opened by Maya: its link. */
  async page(projectId: string): Promise<string> {
    const maya = this.#api.maya;
    const params = { path: { projectId } };
    let page = ok(
      'Reading the page',
      await maya.GET('/api/v1/projects/{projectId}/page', { params }),
    );
    if (page.status !== 'open') {
      page = ok(
        'Opening the page',
        await maya.POST('/api/v1/projects/{projectId}/page/open', { params }),
      );
      this.#log('Page: opened');
    } else {
      this.#log('Page: open');
    }
    if (page.url === null) throw new SeedFailed('The open page has no link');
    return page.url;
  }

  /** Everyone applies through the page, and Maya picks them. */
  async team(
    projectId: string,
    pageUrl: string,
    roles: Map<string, string>,
    users: Users,
  ): Promise<void> {
    const maya = this.#api.maya;
    const token = new URL(pageUrl).pathname.split('/').at(-1) ?? '';
    const members = ok(
      'Reading the members',
      await maya.GET('/api/v1/projects/{projectId}/members', { params: { path: { projectId } } }),
    ).items;
    const picked: string[] = [];
    for (const applicant of APPLICANTS) {
      if (members.some((member) => member.userId === users[applicant.person])) continue;
      const api = this.#api[applicant.person];
      const who = nameOf(applicant.person);
      const mine = ok(
        `Reading ${who}’s applications`,
        await api.GET('/api/v1/me/applications', { params: { query: { limit: 100 } } }),
      ).items;
      let application = mine.find(
        (item) => item.project.id === projectId && item.status === 'open',
      );
      if (!application) {
        const roleId = roles.get(applicant.role);
        if (roleId === undefined) throw new SeedFailed(`No ${applicant.role} role to apply for`);
        application = ok(
          `${who} applying`,
          await api.POST('/api/v1/pages/{token}/applications', {
            params: { path: { token } },
            body: {
              roleId,
              videoUrl: applicant.videoUrl,
              answers: [...applicant.answers],
              adultConfirmed: true,
            },
          }),
        );
      }
      ok(
        `Maya picking ${who}`,
        await maya.POST('/api/v1/projects/{projectId}/applications/{applicationId}/accept', {
          params: { path: { projectId, applicationId: application.id } },
        }),
      );
      picked.push(who);
    }
    this.#log(`Team: ${picked.length > 0 ? `Maya picked ${picked.join(', ')}` : 'all there'}`);
  }

  /**
   * The terms: Maya proposes the split and everyone agrees, Theo last. With `until`, Theo is
   * left to agree. Answers the agreed version, or the open one still waiting on Theo.
   */
  async terms(projectId: string, users: Users, until: 'terms' | undefined): Promise<Proposal> {
    const maya = this.#api.maya;
    const params = { path: { projectId } };
    const versions = ok(
      'Reading the terms',
      await maya.GET('/api/v1/projects/{projectId}/terms/proposals', {
        params: { ...params, query: { limit: 20 } },
      }),
    ).items;
    const agreed = versions.find((version) => version.status === 'accepted');
    if (agreed) {
      this.#log(`Terms: version ${String(agreed.version)} agreed`);
      return agreed;
    }
    let open =
      versions.find((version) => version.status === 'open') ??
      ok(
        'Maya proposing the terms',
        await maya.POST('/api/v1/projects/{projectId}/terms/proposals', {
          params,
          body: this.#proposal(users),
        }),
      );
    for (const person of EVERYONE) {
      if (!open.awaiting.includes(users[person])) continue;
      if (person === 'theo' && until === 'terms') continue;
      open = ok(
        `${nameOf(person)} agreeing the terms`,
        await this.#api[person].POST(
          '/api/v1/projects/{projectId}/terms/proposals/{version}/accept',
          { params: { path: { projectId, version: open.version } } },
        ),
      );
    }
    const agreedBy = EVERYONE.length - open.awaiting.length;
    this.#log(
      open.status === 'accepted'
        ? `Terms: everyone agreed version ${String(open.version)}`
        : `Terms: ${String(agreedBy)} of ${String(EVERYONE.length)} agreed, waiting on Theo`,
    );
    return open;
  }

  #proposal(users: Users) {
    const calendar = this.#calendar;
    return {
      startDate: calendar.today,
      endDate: calendar.release,
      releaseDate: calendar.release,
      notes: TERMS_NOTES,
      currency: CURRENCY,
      sources: sources(users.maya),
      costsRepaidFirst: false,
      deliverables: deliverables(calendar).map((item) => ({
        userId: users[item.person],
        description: item.description,
        dueDate: item.dueDate,
      })),
      split: SPLIT.map(({ person, pay }) =>
        pay.kind === 'share'
          ? { userId: users[person], kind: 'share' as const, bps: pay.bps }
          : { userId: users[person], kind: 'fixed' as const, cents: pay.cents },
      ),
    };
  }

  /** Maya starts the project once its terms are agreed. */
  async activate(projectId: string): Promise<void> {
    const maya = this.#api.maya;
    const params = { path: { projectId } };
    const project = ok(
      'Reading the project',
      await maya.GET('/api/v1/projects/{projectId}', { params }),
    );
    if (project.status === 'forming') {
      ok(
        'Starting the project',
        await maya.POST('/api/v1/projects/{projectId}/activate', { params }),
      );
      this.#log('Project: started');
    }
  }

  /** The board, T-1 to T-21, each task added by its own person: T-12's id. */
  async board(projectId: string, agreed: Proposal, users: Users): Promise<string> {
    const params = { path: { projectId } };
    const there = ok(
      'Reading the board',
      await this.#api.maya.GET('/api/v1/projects/{projectId}/tasks', {
        params: { ...params, query: { limit: 100 } },
      }),
    ).items;
    const keys = new Map<string, string>();
    for (const item of deliverables(this.#calendar)) {
      if (item.tag === undefined) continue;
      const found = agreed.deliverables.find(
        (deliverable) =>
          deliverable.userId === users[item.person] && deliverable.description === item.description,
      );
      if (found?.key !== undefined) keys.set(item.tag, found.key);
    }
    let added = 0;
    let trailer = there.find((task) => task.title === TRAILER);
    for (const task of board(this.#calendar)) {
      if (there.some((item) => item.title === task.title)) continue;
      const api = this.#api[task.by];
      const made = ok(
        `${nameOf(task.by)} adding “${task.title}”`,
        await api.POST('/api/v1/projects/{projectId}/tasks', {
          params,
          body: {
            title: task.title,
            description: task.description ?? null,
            kind: task.kind,
            assigneeId: task.assignee === null ? null : users[task.assignee],
            dueDate: task.due,
            status: task.status,
            priority: task.priority,
            deliverableKey:
              task.deliverable === undefined ? null : (keys.get(task.deliverable) ?? null),
            requiresReview: task.requiresReview,
            ...(task.blockedReason === undefined ? {} : { blockedReason: task.blockedReason }),
          },
        }),
      );
      for (const text of task.checklist ?? []) {
        ok(
          `${nameOf(task.by)} adding “${text}” to ${made.ref}`,
          await api.POST('/api/v1/projects/{projectId}/tasks/{taskId}/checklist', {
            params: { path: { projectId, taskId: made.id } },
            body: { text },
          }),
        );
      }
      if (task.title === TRAILER) trailer = made;
      added += 1;
    }
    if (trailer === undefined) throw new SeedFailed('The board has no trailer task');
    this.#log(
      `Board: ${added > 0 ? `${String(added)} tasks added` : 'all there'}; the trailer is ${trailer.ref}, Theo’s`,
    );
    return trailer.id;
  }

  /** The group chat's messages and T-12's thread, each posted once. */
  async chat(projectId: string, trailerId: string): Promise<void> {
    const maya = this.#api.maya;
    // Listing a channel opens it the first time.
    const channels = ok(
      'Opening the group chat',
      await maya.GET('/api/v1/projects/{projectId}/channels', { params: { path: { projectId } } }),
    ).items;
    const threads = ok(
      'Opening T-12’s thread',
      await maya.GET('/api/v1/projects/{projectId}/channels', {
        params: { path: { projectId }, query: { taskId: trailerId } },
      }),
    ).items;
    const group = channels.find((channel) => channel.kind === 'project');
    const thread = threads.find((channel) => channel.taskId === trailerId);
    if (!group || !thread) throw new SeedFailed('The project has no group chat or trailer thread');
    const posted =
      (await this.#post(projectId, group.id, GROUP_CHAT)) +
      (await this.#post(projectId, thread.id, TRAILER_THREAD));
    this.#log(`Chat: ${posted > 0 ? `${String(posted)} messages posted` : 'all there'}`);
  }

  async #post(
    projectId: string,
    channelId: string,
    messages: readonly DemoMessage[],
  ): Promise<number> {
    const params = { path: { projectId, channelId } };
    const there = ok(
      'Reading the chat',
      await this.#api.maya.GET('/api/v1/projects/{projectId}/channels/{channelId}/messages', {
        params: { ...params, query: { limit: 100 } },
      }),
    ).items;
    const first = messages[0];
    if (first === undefined || there.some((message) => message.body === first.body)) return 0;
    for (const message of messages) {
      ok(
        `${nameOf(message.who)} posting in the chat`,
        await this.#api[message.who].POST(
          '/api/v1/projects/{projectId}/channels/{channelId}/messages',
          {
            params,
            body: { body: message.body },
          },
        ),
      );
    }
    return messages.length;
  }

  /** Maya's campaign, drafted and launched. */
  async campaign(projectId: string): Promise<void> {
    const maya = this.#api.maya;
    const params = { path: { projectId } };
    const read = await maya.GET('/api/v1/projects/{projectId}/campaign', { params });
    let current =
      read.response.status === 404
        ? ok(
            'Drafting the campaign',
            await maya.POST('/api/v1/projects/{projectId}/campaign', {
              params,
              body: campaign(this.#calendar),
            }),
          )
        : ok('Reading the campaign', read);
    if (current.status === 'draft') {
      current = ok(
        'Launching the campaign',
        await maya.POST('/api/v1/projects/{projectId}/campaign/launch', {
          params: { ...params, header: { 'if-match': etag(current.version) } },
        }),
      );
      this.#log(`Campaign: launched, until ${current.deadline}`);
    } else {
      this.#log(`Campaign: ${current.status}`);
    }
  }

  /** The cook-along's tickets on sale, and the cookbook a draft. */
  async offers(projectId: string): Promise<void> {
    const maya = this.#api.maya;
    const params = { path: { projectId } };
    const there = ok(
      'Reading the offers',
      await maya.GET('/api/v1/projects/{projectId}/offers', { params }),
    ).items;
    const changes: string[] = [];
    for (const offer of offers(this.#calendar)) {
      let current = there.find((item) => item.title === offer.body.title);
      if (!current) {
        current = ok(
          `Writing “${offer.body.title}”`,
          await maya.POST('/api/v1/projects/{projectId}/offers', { params, body: offer.body }),
        );
        changes.push(`wrote “${offer.body.title}”`);
      }
      if (offer.onSale && current.status === 'draft') {
        ok(
          `Putting “${offer.body.title}” on sale`,
          await maya.POST('/api/v1/projects/{projectId}/offers/{offerId}/activate', {
            params: {
              path: { projectId, offerId: current.id },
              header: { 'if-match': etag(current.version) },
            },
          }),
        );
        changes.push(`put “${offer.body.title}” on sale`);
      }
    }
    this.#log(`Offers: ${changes.length > 0 ? changes.join(', ') : 'all there'}`);
  }
}

/**
 * Builds the demo project through the API, or carries on building it: see the module's comment.
 *
 * @throws SeedFailed when the API refuses a step, naming the step and the API's problem
 */
export async function seedDemo(options: SeedOptions): Promise<DemoSeed> {
  const api = clientsFor(options);
  const signIn = await api.maya.GET('/api/v1/me');
  if (signIn.response.status === 401) {
    throw new SeedFailed(
      `The API at ${options.baseUrl} doesn't take development sign-in. Start it with AUTH_MODE=dev, the default outside production.`,
    );
  }
  const seeder = new Seeder(
    api,
    demoCalendar(options.now, options.campaignDays),
    options.log ?? (() => undefined),
  );
  const users = await seeder.people();
  const project = await seeder.project(users);
  const roles = await seeder.roles(project.id);
  const pageUrl = await seeder.page(project.id);
  await seeder.team(project.id, pageUrl, roles, users);
  const terms = await seeder.terms(project.id, users, options.until);
  const result = { projectId: project.id, pageUrl, users };
  if (options.until === 'terms') return { ...result, stoppedAt: 'terms' };
  if (terms.status !== 'accepted') throw new SeedFailed('The terms were not agreed');
  await seeder.activate(project.id);
  const trailerId = await seeder.board(project.id, terms, users);
  await seeder.chat(project.id, trailerId);
  await seeder.campaign(project.id);
  await seeder.offers(project.id);
  return { ...result, stoppedAt: null };
}

function usage(problem: string): never {
  process.stderr.write(
    `${problem}\nUsage: corepack pnpm seed:demo [--api <http://localhost:4000>] [--until terms] [--campaign-days <1-60>]\n`,
  );
  process.exit(2);
}

function commandLine(): { baseUrl: string; until?: 'terms'; campaignDays: number } {
  let values: { api?: string; until?: string; 'campaign-days'?: string };
  try {
    ({ values } = parseArgs({
      options: {
        api: { type: 'string', default: 'http://localhost:4000' },
        until: { type: 'string' },
        'campaign-days': { type: 'string', default: '3' },
      },
    }));
  } catch (error) {
    usage(error instanceof Error ? error.message : String(error));
  }
  const api = values.api ?? '';
  if (!URL.canParse(api) || !/^https?:$/.test(new URL(api).protocol)) {
    usage('--api must be an http(s) URL.');
  }
  if (values.until !== undefined && values.until !== 'terms') usage('--until takes only terms.');
  const campaignDays = Number(values['campaign-days']);
  if (!Number.isInteger(campaignDays) || campaignDays < 1 || campaignDays > 60) {
    usage('--campaign-days must be a whole number from 1 to 60.');
  }
  return {
    baseUrl: new URL(api).origin,
    ...(values.until === 'terms' ? { until: 'terms' as const } : {}),
    campaignDays,
  };
}

async function main(): Promise<void> {
  const { baseUrl, until, campaignDays } = commandLine();
  const say = (line: string) => process.stdout.write(`${line}\n`);
  try {
    const seeded = await seedDemo({
      baseUrl,
      now: new Date(),
      campaignDays,
      log: say,
      ...(until === undefined ? {} : { until }),
    });
    say('');
    say(`${TITLE}: ${seeded.pageUrl}`);
    say(`Sign in as ${EVERYONE.join(', ')} with X-Dev-User; Maya owns it.`);
    if (seeded.stoppedAt === 'terms') {
      say('Stopped at the terms: Theo has yet to agree. Run it again without --until to finish.');
    }
  } catch (error) {
    if (error instanceof SeedFailed) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    if (error instanceof TypeError) {
      process.stderr.write(
        `Nothing answers at ${baseUrl}: start the API with corepack pnpm dev.\n`,
      );
      process.exit(1);
    }
    throw error;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
