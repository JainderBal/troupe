import { type FormEvent, useState } from 'react';
import { unwrap } from '../../api/errors';
import { useApiMutation, useApiQuery } from '../../api/queries';
import { Avatar } from '../../ui/avatar';
import { sayError } from '../../ui/say';
import { copyText } from '../../ui/copy';

const SAID = {
  suggested: 'Suggested, waiting for an owner',
  pending: 'Invited',
  accepted: 'Joined',
  declined: 'Said no',
  revoked: 'Taken back',
  expired: 'Expired',
} as const;

/** Bring people in by handle or email; owners send, members suggest. */
export function TeamInvites(props: { readonly projectId: string; readonly canSend: boolean }) {
  const { projectId } = props;
  const key = ['project', projectId, 'invitations'] as const;
  const list = useApiQuery(key, (client) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/invitations', {
        params: { path: { projectId }, query: { limit: 50 } },
      }),
    ),
  );
  const [who, setWho] = useState('');
  const [copied, setCopied] = useState<string | null>(null);
  const [links, setLinks] = useState<Readonly<Record<string, string>>>({});
  const send = useApiMutation(
    (client) => {
      const v = who.trim().replace(/^@/, '');
      return unwrap(
        client.POST('/api/v1/projects/{projectId}/invitations', {
          params: { path: { projectId } },
          body: v.includes('@') ? { email: v } : { handle: v },
        }),
      );
    },
    [key],
  );
  const revoke = useApiMutation(
    (client, invitationId: string) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/invitations/{invitationId}/revoke', {
          params: { path: { projectId, invitationId } },
        }),
      ),
    [key],
  );
  const items = (list.data?.items ?? []).filter((i) => i.status !== 'revoked');
  const failed = send.error ?? revoke.error;
  return (
    <div className="inv">
      <form
        className="ws-newtask"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (who.trim())
            send.mutate(undefined, {
              onSuccess: (sent) => {
                setWho('');
                if (sent.link) setLinks({ ...links, [sent.id]: sent.link });
              },
            });
        }}
      >
        <input
          className="inp"
          placeholder="A handle like @ana, or an email"
          aria-label="Who to invite"
          value={who}
          onChange={(e) => setWho(e.target.value)}
        />
        <button className="btn line" type="submit" disabled={!who.trim() || send.isPending}>
          {props.canSend ? 'Invite' : 'Suggest'}
        </button>
      </form>
      {items.map((i) => (
        <div className="member" key={i.id}>
          <Avatar id={i.invitee?.userId ?? i.id} url={i.invitee?.avatarUrl ?? null} size="xs" />
          <div>
            <b>{i.invitee?.displayName ?? i.inviteeEmail}</b>
            <span>
              {SAID[i.status]}
              {i.invitee?.handle ? `, @${i.invitee.handle}` : ''}
            </span>
          </div>
          <span className="end">
            {links[i.id] && i.status === 'pending' && (
              <button
                className="btn xs ghost"
                type="button"
                onClick={() => {
                  void copyText(links[i.id]!);
                  setCopied(i.id);
                }}
              >
                {copied === i.id ? 'Copied' : 'Copy invite link'}
              </button>
            )}
            {props.canSend && (i.status === 'pending' || i.status === 'suggested') && (
              <button
                className="btn xs ghost"
                type="button"
                disabled={revoke.isPending}
                onClick={() => revoke.mutate(i.id)}
              >
                Take back
              </button>
            )}
          </span>
        </div>
      ))}
      {failed && <p className="help ws-err">{sayError(failed)}</p>}
    </div>
  );
}
