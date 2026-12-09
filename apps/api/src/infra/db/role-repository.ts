import { and, asc, eq } from 'drizzle-orm';
import type { Pay, Role } from '../../domain/roles.js';
import { type RoleRepository, roleNotFound } from '../../repositories/roles.js';
import { roles } from './schema/roles.js';
import type { PostgresUnitOfWork } from './unit-of-work.js';

type RoleRow = typeof roles.$inferSelect;
type PayColumns = Pick<RoleRow, 'payKind' | 'payBps' | 'payCents' | 'payCurrency'>;

/** The pay columns for a role's pay: those of its kind set, the others null. */
function payColumns(pay: Pay): PayColumns {
  switch (pay.kind) {
    case 'share':
      return { payKind: 'share', payBps: pay.bps, payCents: null, payCurrency: null };
    case 'fixed':
      return { payKind: 'fixed', payBps: null, payCents: pay.cents, payCurrency: pay.currency };
    case 'credit':
      return { payKind: 'credit', payBps: null, payCents: null, payCurrency: null };
  }
}

function payOf(row: RoleRow): Pay {
  const { payKind, payBps, payCents, payCurrency } = row;
  if (payKind === 'share' && payBps !== null) return { kind: 'share', bps: payBps };
  if (payKind === 'fixed' && payCents !== null && payCurrency !== null) {
    return { kind: 'fixed', cents: payCents, currency: payCurrency };
  }
  if (payKind === 'credit') return { kind: 'credit' };
  // `roles_pay_check` rules this out.
  throw new Error(`role ${row.id} has pay columns that do not match its kind`);
}

function toRow(role: Role): RoleRow {
  const { pay, questions, ...rest } = role;
  return { ...rest, questions: [...questions], ...payColumns(pay) };
}

function toRole(row: RoleRow): Role {
  const { payKind: _kind, payBps: _bps, payCents: _cents, payCurrency: _currency, ...rest } = row;
  return { ...rest, pay: payOf(row) };
}

export class PostgresRoleRepository implements RoleRepository {
  readonly #uow: PostgresUnitOfWork;

  constructor(uow: PostgresUnitOfWork) {
    this.#uow = uow;
  }

  async insert(role: Role): Promise<void> {
    await this.#uow.executor().insert(roles).values(toRow(role));
  }

  async get(projectId: string, id: string): Promise<Role | null> {
    const [row] = await this.#uow
      .executor()
      .select()
      .from(roles)
      .where(and(eq(roles.projectId, projectId), eq(roles.id, id)));
    return row === undefined ? null : toRole(row);
  }

  async update(role: Role): Promise<void> {
    const { id, projectId, ...changes } = toRow(role);
    const updated = await this.#uow
      .executor()
      .update(roles)
      .set(changes)
      .where(and(eq(roles.projectId, projectId), eq(roles.id, id)))
      .returning({ id: roles.id });
    if (updated.length === 0) throw roleNotFound();
  }

  async list(projectId: string): Promise<Role[]> {
    const rows = await this.#uow
      .executor()
      .select()
      .from(roles)
      .where(eq(roles.projectId, projectId))
      .orderBy(asc(roles.position), asc(roles.id));
    return rows.map(toRole);
  }
}
