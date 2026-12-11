import {
  DEFAULT_CURRENCY,
  DEFAULT_LEAVER_RULE,
  defaultSource,
  type Terms,
} from '../domain/terms.js';

/** The money terms (#95) of a proposal that names none of them: their defaults. */
export function defaultMoneyTerms(
  conceptOwnerId: string,
): Pick<
  Terms,
  'releaseDate' | 'currency' | 'sources' | 'costsRepaidFirst' | 'conceptOwnerId' | 'leaverRule'
> {
  return {
    releaseDate: null,
    currency: DEFAULT_CURRENCY,
    sources: [defaultSource()],
    costsRepaidFirst: false,
    conceptOwnerId,
    leaverRule: DEFAULT_LEAVER_RULE,
  };
}

/** A request to an app as a development user, as the container and route tests make them. */
export type DevCall = (
  name: string,
  method: string,
  path: string,
  body?: unknown,
) => Response | Promise<Response>;

/**
 * Through the API, `proposer` proposes even terms between the two of them and `accepter` accepts:
 * the agreement makes whichever of them is still joining a member, who sees the work (#94).
 */
export async function agreeEvenly(
  call: DevCall,
  projectId: string,
  proposer: string,
  accepter: string,
): Promise<void> {
  const idOf = async (name: string) =>
    ((await (await call(name, 'GET', '/api/v1/me')).json()) as { id: string }).id;
  const proposals = `/api/v1/projects/${projectId}/terms/proposals`;
  const proposed = await call(proposer, 'POST', proposals, {
    deliverables: [],
    split: [
      { userId: await idOf(proposer), bps: 5_000 },
      { userId: await idOf(accepter), bps: 5_000 },
    ],
  });
  if (proposed.status !== 201) {
    throw new Error(`proposing the terms answered ${String(proposed.status)}`);
  }
  const { version } = (await proposed.json()) as { version: number };
  const accepted = await call(accepter, 'POST', `${proposals}/${String(version)}/accept`);
  if (accepted.status !== 200) {
    throw new Error(`accepting the terms answered ${String(accepted.status)}`);
  }
}

/** What `agreeEvenly` puts in the project's activity feed, newest first. */
export const AGREED_EVENTS: readonly string[] = [
  'member.joined',
  'agreement.created',
  'terms.accepted',
  'terms.member_accepted',
  'terms.proposed',
];
