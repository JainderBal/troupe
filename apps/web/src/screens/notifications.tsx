import type { paths } from '@troupe/client';
import { useNavigate } from 'react-router';
import { unwrap } from '../api/errors';
import { useApiMutation, useApiQuery } from '../api/queries';
import { Avatar } from '../ui/avatar';
import { money, when } from '../ui/format';
import { YouFrame } from './you-frame';

type Notification =
  paths['/api/v1/me/notifications']['get']['responses'][200]['content']['application/json']['items'][number];

/** What the notification says, and where it takes you. */
function describe(n: Notification): { text: string; to: string } {
  const p = n.project ? `/projects/${n.project.id}` : '/';
  const who = n.actor?.displayName ?? 'Someone';
  const via = n.via === 'claude_code' ? ' (via Claude Code)' : '';
  switch (n.type) {
    case 'application_received':
      return {
        text: `${who} applied to be ${n.data.roleTitle ?? 'on the team'}`,
        to: `${p}/people`,
      };
    case 'application_accepted':
      return { text: `You’re on the team as ${n.data.roleTitle ?? 'a member'}`, to: `${p}/terms` };
    case 'application_declined':
      return { text: `Not this time for ${n.data.roleTitle ?? 'the role'}`, to: '/' };
    case 'terms_waiting':
      return { text: `${who} proposed the split. It needs your agreement`, to: `${p}/terms` };
    case 'task_assigned':
      return { text: `${who}${via} gave you “${n.data.title}”`, to: `${p}/tasks/${n.data.taskId}` };
    case 'mentioned':
      return {
        text: `${who}${via} mentioned you`,
        to:
          n.data.channelKind === 'task' && 'taskId' in n.data && n.data.taskId
            ? `${p}/tasks/${n.data.taskId}`
            : `${p}/chat`,
      };
    case 'contribution_requested':
      return {
        text: `Chip in ${money(n.data.amountCents, n.data.currency)} for ${n.data.purpose}`,
        to: `${p}/costs`,
      };
    case 'contribution_reminder':
      return { text: `Reminder: chip in for ${n.data.purpose}`, to: `${p}/costs` };
    case 'payout_proposed':
      return {
        text: `${who} proposed payout ${n.data.number}. It needs your approval`,
        to: `${p}/money`,
      };
    case 'payout_account_needed':
      return {
        text: 'Money is waiting for you. Set up payouts to receive it',
        to: '/settings/payouts',
      };
    case 'payout_held':
      return { text: 'Your cut is held until you set up payouts', to: '/settings/payouts' };
    case 'campaign_ended':
      return {
        text:
          n.data.outcome === 'funded'
            ? 'The campaign was funded'
            : 'The campaign ended without reaching its goal',
        to: `${p}/money`,
      };
    case 'release_day':
      return { text: 'It’s release day. Post your part', to: `${p}/chat` };
    case 'invitation_received':
      return { text: `${who} invited you to join`, to: `/invitations/claim` };
    case 'invitation_suggested':
      return { text: `${who} suggested inviting someone`, to: `${p}/people` };
    case 'submission_approved':
      return {
        text: `${who} approved your work on “${n.data.title}”`,
        to: `${p}/tasks/${n.data.taskId}`,
      };
    case 'changes_requested':
      return {
        text: `${who} asked for changes on “${n.data.title}”`,
        to: `${p}/tasks/${n.data.taskId}`,
      };
    case 'cost_release_held':
      return {
        text: `${n.data.purpose} is funded, but the buyer needs to set up payouts`,
        to: `${p}/costs`,
      };
    case 'cost_receipt_overdue':
      return { text: `The receipt for ${n.data.purpose} is overdue`, to: `${p}/costs` };
    case 'settle_up_due':
      return { text: `Time to settle up ${n.data.label}`, to: `${p}/money` };
    case 'ship_by_warning':
      return {
        text: `Ship by ${n.data.shipBy}, or the project is cancelled and backers refunded`,
        to: `${p}/money`,
      };
    case 'cancel_requested':
      return { text: `${who} asked to cancel the project`, to: `${p}/terms` };
    case 'project_cancelled':
      return { text: 'The project was cancelled. Backers and buyers are refunded', to: p };
    case 'reconciliation_mismatch':
      return { text: `The money check found ${n.data.mismatches} differences`, to: `${p}/money` };
  }
}

export function NotificationsScreen() {
  const navigate = useNavigate();
  const list = useApiQuery(['notifications', 'list'], (client) =>
    unwrap(client.GET('/api/v1/me/notifications', { params: { query: { limit: 50 } } })),
  );
  const read = useApiMutation(
    (client, id: string) =>
      unwrap(
        client.POST('/api/v1/me/notifications/{notificationId}/read', {
          params: { path: { notificationId: id } },
        }),
      ),
    [['notifications']],
  );
  const readAll = useApiMutation(
    (client) => unwrap(client.POST('/api/v1/me/notifications/read-all')),
    [['notifications']],
  );
  const items = list.data?.items ?? [];
  return (
    <YouFrame
      title="Notifications"
      action={
        items.some((n) => !n.readAt) && (
          <button className="btn ghost sm" type="button" onClick={() => readAll.mutate(undefined)}>
            Mark all read
          </button>
        )
      }
    >
      <ul className="nt-list">
        {items.length === 0 && !list.isPending && (
          <li className="empty">
            <b>All caught up</b>
            <span>Applications, splits to agree, tasks and money that needs you show up here.</span>
          </li>
        )}
        {items.map((n) => {
          const d = describe(n);
          return (
            <li key={n.id}>
              <button
                className={n.readAt ? 'nt' : 'nt unread'}
                type="button"
                onClick={() => {
                  if (!n.readAt) read.mutate(n.id);
                  void navigate(d.to);
                }}
              >
                <Avatar
                  id={n.actor?.userId ?? n.project?.id ?? n.id}
                  url={n.actor?.avatarUrl ?? null}
                />
                <span className="nt-body">
                  <b>{d.text}</b>
                  <small>
                    {n.project ? `${n.project.title} · ` : ''}
                    {when(n.createdAt)}
                  </small>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </YouFrame>
  );
}
