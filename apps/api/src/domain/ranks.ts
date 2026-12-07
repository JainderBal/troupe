/**
 * Fractional ranks (#19): the order of a board's tasks, as strings that sort by plain byte
 * comparison (`COLLATE "C"` in Postgres). A rank is a base-36 fraction written without its "0.",
 * so `i` is 0.5 and `i8` a little more. There is always room between two ranks, so moving a task
 * rewrites its own rank and no other. Between two neighbours a rank is their midpoint; at either
 * end of a column it is one step past its neighbour, so a column that grows at one end (new
 * tasks at the bottom, finished ones in `done`) gains a character only every 35 tasks or so.
 */
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;

/** Base-36 digits, never ending in 0, so there is always room below a rank too. */
const RANK = /^[0-9a-z]*[1-9a-z]$/;

export function isRank(value: string): boolean {
  return RANK.test(value);
}

function digitAt(value: string, index: number): number {
  const char = value[index];
  return char === undefined ? 0 : DIGITS.indexOf(char);
}

/** The digits strictly between the fractions `low` ('' for 0) and `high` (null for 1). */
function midpoint(low: string, high: string | null): string {
  if (high !== null) {
    // Digits both share are the start of the answer too.
    let shared = 0;
    while (shared < high.length && digitAt(low, shared) === digitAt(high, shared)) shared += 1;
    if (shared > 0) return high.slice(0, shared) + midpoint(low.slice(shared), high.slice(shared));
  }
  const first = digitAt(low, 0);
  const last = high === null ? BASE : digitAt(high, 0);
  if (last - first > 1) return DIGITS[Math.round((first + last) / 2)]!;
  // The first digits are neighbours: `high`'s first digit alone is between them if `high` goes
  // on after it; otherwise keep `low`'s first digit and go one place further.
  if (high !== null && high.length > 1) return high.slice(0, 1);
  return DIGITS[first]! + midpoint(low.slice(1), null);
}

/** A rank above `rank`: one step up at its first digit that can still rise (`i5` → `j`). */
function stepUp(rank: string): string {
  const index = [...rank].findIndex((char) => char !== DIGITS[BASE - 1]);
  if (index === -1) return rank + DIGITS[1]!;
  return rank.slice(0, index) + DIGITS[digitAt(rank, index) + 1]!;
}

/**
 * A rank below `rank`: one step down at its first digit that can fall (`i` → `h`). A 1 becomes
 * `0z`, since a rank never ends in 0; a rank has a digit above 0, so there is always one.
 */
function stepDown(rank: string): string {
  const index = [...rank].findIndex((char) => char !== DIGITS[0]);
  const digit = digitAt(rank, index);
  const prefix = rank.slice(0, index);
  return digit > 1 ? prefix + DIGITS[digit - 1]! : prefix + DIGITS[0] + DIGITS[BASE - 1]!;
}

/**
 * A rank after `before` and before `after`; null leaves that end open. Two neighbours always have
 * room between them, so this never fails for ranks it made.
 *
 * @throws Error when `before` is not below `after`, or either is not a rank: a programming error
 */
export function rankBetween(before: string | null, after: string | null): string {
  for (const rank of [before, after]) {
    if (rank !== null && !isRank(rank)) throw new Error(`"${rank}" is not a rank.`);
  }
  if (before === null) return after === null ? DIGITS[BASE / 2]! : stepDown(after);
  if (after === null) return stepUp(before);
  if (before >= after) throw new Error(`There is no rank between "${before}" and "${after}".`);
  return midpoint(before, after);
}
