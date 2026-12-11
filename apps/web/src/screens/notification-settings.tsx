import type { components } from '@troupe/client';
import { unwrap } from '../api/errors';
import { useApiMutation, useApiQuery } from '../api/queries';
import { sayError } from '../ui/say';

type Pref = components['schemas']['NotificationPreferences']['items'][number];

const GROUPS: readonly (readonly [string, readonly (readonly [Pref['type'], string])[]])[] = [
  [
    'Joining',
    [
      ['invitation_received', 'Someone invites you to a project'],
      ['invitation_suggested', 'A member suggests someone to invite'],
      ['application_received', 'Someone applies to your project'],
      ['application_accepted', 'Your application is accepted'],
      ['application_declined', 'Your application isn’t picked'],
      ['terms_waiting', 'The split is waiting for your OK'],
    ],
  ],
  [
    'The work',
    [
      ['mentioned', 'Someone mentions you'],
      ['task_assigned', 'A task is assigned to you'],
      ['submission_approved', 'Your work is approved'],
      ['changes_requested', 'Someone asks for changes'],
      ['ship_by_warning', 'A deadline is close'],
      ['release_day', 'It’s release day'],
    ],
  ],
  [
    'Money',
    [
      ['contribution_requested', 'A cost asks you to chip in'],
      ['contribution_reminder', 'A reminder to chip in'],
      ['cost_release_held', 'A cost’s money is held'],
      ['cost_receipt_overdue', 'A receipt is overdue'],
      ['campaign_ended', 'A campaign ends'],
      ['payout_proposed', 'A payout is proposed'],
      ['payout_held', 'Your payout is held'],
      ['payout_account_needed', 'You need a payout account'],
      ['settle_up_due', 'A settle-up is due'],
      ['reconciliation_mismatch', 'The money doesn’t add up'],
    ],
  ],
  [
    'The project',
    [
      ['cancel_requested', 'Someone asks to cancel'],
      ['project_cancelled', 'A project is cancelled'],
    ],
  ],
];

/** What Troupe tells you about, in the app and by email. */
export function NotificationSettings() {
  const key = ['me', 'notification-preferences'] as const;
  const prefs = useApiQuery(key, (client) =>
    unwrap(client.GET('/api/v1/me/notification-preferences', {})),
  );
  const save = useApiMutation(
    (client, items: readonly Pref[]) =>
      unwrap(client.PUT('/api/v1/me/notification-preferences', { body: { items: [...items] } })),
    [key],
  );
  const items = prefs.data?.items ?? [];
  const get = (type: Pref['type']) =>
    items.find((p) => p.type === type) ?? { type, inApp: true, email: true };
  const set = (type: Pref['type'], change: Partial<Pick<Pref, 'inApp' | 'email'>>) =>
    save.mutate([{ ...get(type), ...change }]);
  return (
    <div className="nset">
      <p className="muted">
        Email goes out once email is turned on for Troupe; until then, these choices are saved for
        it.
      </p>
      {GROUPS.map(([group, rows]) => (
        <section key={group}>
          <div className="nset-row nset-h">
            <h2>{group}</h2>
            <span>In the app</span>
            <span>Email</span>
          </div>
          {rows.map(([type, label]) => {
            const p = get(type);
            return (
              <div className="nset-row" key={type}>
                <span>{label}</span>
                <input
                  type="checkbox"
                  aria-label={`${label}, in the app`}
                  checked={p.inApp}
                  disabled={save.isPending}
                  onChange={(e) => set(type, { inApp: e.target.checked })}
                />
                <input
                  type="checkbox"
                  aria-label={`${label}, by email`}
                  checked={p.email}
                  disabled={save.isPending}
                  onChange={(e) => set(type, { email: e.target.checked })}
                />
              </div>
            );
          })}
        </section>
      ))}
      {save.isError && <p className="help ws-err">{sayError(save.error)}</p>}
    </div>
  );
}
