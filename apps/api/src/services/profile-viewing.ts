import { NotFound } from '../domain/errors.js';
import { canSeeProfile, isDiscoverable, normalizeHandle } from '../domain/profiles.js';
import type { Actor, User } from '../domain/users.js';
import type { ApplicationRepository } from '../repositories/applications.js';
import type { MembershipRepository } from '../repositories/projects.js';
import type { UserRepository } from '../repositories/users.js';

export interface ProfileViewingDeps {
  readonly users: UserRepository;
  /** Whether two people share a current project (#89). */
  readonly memberships: MembershipRepository;
  /** Whether the viewer owns a project the person has an open application to (#93). */
  readonly applications: ApplicationRepository;
}

export function creatorNotFound(): NotFound {
  return new NotFound('creator_not_found', 'No creator has that handle.');
}

/**
 * The creator who holds a handle, when the actor may see their profile (#89): their own, that of
 * someone they share a current project with, or that of someone with an open application to a
 * project they own (#93). Whatever the profile shows, such as its credits (#101), goes with it.
 *
 * @throws NotFound `creator_not_found` for anyone else, exactly as for a handle nobody holds (or
 *   a deleted creator's), so a hidden profile never shows that it exists
 */
export async function visibleCreator(
  deps: ProfileViewingDeps,
  actor: Actor,
  handleInput: string,
): Promise<User & { readonly handle: string }> {
  const { users, memberships, applications } = deps;
  const handle = normalizeHandle(handleInput);
  const person = handle === '' ? null : await users.getByHandle(handle);
  if (person === null || !isDiscoverable(person)) throw creatorNotFound();
  const someoneElse = person.id !== actor.userId;
  const shareProject = someoneElse && (await memberships.shareProject(actor.userId, person.id));
  const reviewsApplication =
    someoneElse && !shareProject && (await applications.reviewing(actor.userId, person.id));
  if (!canSeeProfile({ viewerId: actor.userId, person, shareProject, reviewsApplication })) {
    throw creatorNotFound();
  }
  return person;
}
