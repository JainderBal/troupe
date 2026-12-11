import type { components } from '@troupe/client';
import { money } from './format';

type Pay = components['schemas']['Pay'];

/** What a role pays, the way the prototype says it: `A 7% share`, `CA$600`, `Credit only`. */
export function payText(pay: Pay): string {
  if (pay.kind === 'share') return `A ${(pay.bps / 100).toLocaleString('en-US')}% share`;
  if (pay.kind === 'fixed') return money(pay.cents, pay.currency);
  return 'Credit only';
}

/** Paid and in-person roles are always 18 and over. */
export function adultsOnly(role: {
  readonly pay: Pay;
  readonly adultsOnly: boolean;
  readonly inPerson: boolean;
}): boolean {
  return role.adultsOnly || role.pay.kind !== 'credit' || role.inPerson;
}
