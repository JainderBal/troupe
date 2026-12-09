import { Conflict } from './errors.js';
import type { Membership } from './projects.js';
import type { Role } from './roles.js';

/**
 * Referral codes (#14): 8 characters from an alphabet without look-alikes (no 0, 1, I, L, O or
 * U), so a code read aloud or copied by hand still works. 30^8 is about 6.6 × 10^11 codes.
 */
export const REF_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const REF_CODE_LENGTH = 8;

const REF_CODE = new RegExp(`^[${REF_CODE_ALPHABET}]{${REF_CODE_LENGTH}}$`);

/** A code as people may type it: any case, with spaces or dashes around or inside it. */
export function normalizeRefCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}

export function isRefCode(value: string): boolean {
  return REF_CODE.test(value);
}

/**
 * The code a `?ref=` carries, or null when there is none or it can't be one. A bad ref is
 * ignored, never an error: the visit or sale it came with still counts, credited to nobody.
 */
export function parseRefCode(input: string | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  const code = normalizeRefCode(input);
  return isRefCode(code) ? code : null;
}

/** The code whose characters are the alphabet positions given (as many as `REF_CODE_LENGTH`). */
export function refCodeFrom(positions: readonly number[]): string {
  if (positions.length !== REF_CODE_LENGTH) {
    throw new RangeError(`A referral code has ${REF_CODE_LENGTH} characters.`);
  }
  return positions
    .map((position) => {
      const char = REF_CODE_ALPHABET[position];
      if (char === undefined) throw new RangeError(`No referral code character at ${position}.`);
      return char;
    })
    .join('');
}

/** Why a membership ended. */
export type LeaveReason = 'left' | 'removed' | 'account_deleted';

/**
 * A project always has an owner. Call it with how many owners a change would leave, under the
 * project's row lock, so two owners stepping down at once cannot both pass.
 *
 * @throws Conflict `last_owner` when none would be left
 */
export function assertOwnerRemains(ownersAfter: number): void {
  if (ownersAfter < 1) {
    throw new Conflict('last_owner', 'A project needs an owner. Make someone else an owner first.');
  }
}

/**
 * Someone still joining (#94), whom an owner tried to make an owner or a member: they become a
 * member when an agreement that names them is in force, and can be made an owner after that.
 */
export function memberJoining(): Conflict {
  return new Conflict(
    'member_joining',
    'They are still joining. They become a member once the terms that name them are agreed.',
  );
}

/**
 * Someone picked for the project (#94), from an application or an invitation: a joining member
 * until an agreement that names them is in force. Someone who was in it before comes back on
 * their old row (`previous`), with its id and referral code; a newcomer gets `fresh`. Either way
 * they choose again whether the page shows them.
 *
 * @param roleId the open role they were picked for, if any
 */
export function joiningMembership(
  previous: Membership | null,
  fresh: () => Pick<Membership, 'id' | 'projectId' | 'userId' | 'refCode'>,
  roleId: string | null,
  now: Date,
): Membership {
  return {
    ...(previous ?? fresh()),
    role: 'joining',
    roleId,
    showOnPage: false,
    joinedAt: now,
    leftAt: null,
  };
}

/**
 * The joining members an agreement names, now members (#94): from the agreement on, they see the
 * plan and the work. Owners and members it names stay as they are.
 *
 * @param named the users the agreement names
 */
export function promotedBy(
  memberships: readonly Membership[],
  named: ReadonlySet<string>,
): Membership[] {
  return memberships
    .filter(({ role, userId }) => role === 'joining' && named.has(userId))
    .map((membership) => ({ ...membership, role: 'member' }));
}

/**
 * The slots of a role that nobody was picked for (#94): its slots less the current members it
 * names, joining or not. Never below zero: an owner may give a role fewer slots than it has
 * people.
 */
export function slotsLeft(
  role: Pick<Role, 'id' | 'slots'>,
  memberships: readonly Pick<Membership, 'roleId'>[],
): number {
  const filled = memberships.filter(({ roleId }) => roleId === role.id).length;
  return Math.max(0, role.slots - filled);
}

/**
 * Refuses to pick someone for a role with no slot left. A closed role with a slot left still
 * takes people: closing a role stops applications, not decisions on them.
 *
 * @throws Conflict `role_full`
 */
export function assertSlotLeft(left: number): void {
  if (left < 1) {
    throw new Conflict(
      'role_full',
      'Every slot of this role is filled. Give the role another slot first.',
    );
  }
}
