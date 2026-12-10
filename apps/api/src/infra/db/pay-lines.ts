import type { PayLineKind, RevenueSource, SourceKind, SplitLine } from '../../domain/terms.js';

/** A split line as its table keeps it (#95): the pay in the columns of its kind, the rest null. */
export interface PayLineColumns {
  readonly userId: string;
  readonly kind: PayLineKind;
  readonly bps: number | null;
  readonly cents: number | null;
}

export function payLineColumns(line: SplitLine): PayLineColumns {
  switch (line.kind) {
    case 'share':
      return { userId: line.userId, kind: 'share', bps: line.bps, cents: null };
    case 'fixed':
      return { userId: line.userId, kind: 'fixed', bps: null, cents: line.cents };
    case 'credit':
      return { userId: line.userId, kind: 'credit', bps: null, cents: null };
  }
}

/** The line a row holds. The tables' checks keep each kind's column set. */
export function splitLineOf(row: PayLineColumns): SplitLine {
  const { userId, kind, bps, cents } = row;
  if (kind === 'share' && bps !== null) return { userId, kind, bps };
  if (kind === 'fixed' && cents !== null) return { userId, kind, cents };
  if (kind === 'credit') return { userId, kind };
  throw new Error(`the split line of ${userId} has pay columns that do not match its kind`);
}

export function sourceOf(row: {
  readonly key: string;
  readonly label: string;
  readonly kind: SourceKind;
  readonly receiverId: string | null;
}): RevenueSource {
  return { key: row.key, label: row.label, kind: row.kind, receiverId: row.receiverId };
}
