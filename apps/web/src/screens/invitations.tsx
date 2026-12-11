import { useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { unwrap } from '../api/errors';
import { useApiMutation, useApiQuery } from '../api/queries';
import { Avatar } from '../ui/avatar';
import { when } from '../ui/format';
import { sayError } from '../ui/say';
import { YouFrame } from './you-frame';

/** Invitations to join a project: from an invite link (?token=) or waiting in your inbox. */
export function InvitationsScreen() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const navigate = useNavigate();
  const key = ['me', 'invitations'] as const;
  const mine = useApiQuery(key, (client) => unwrap(client.GET('/api/v1/me/invitations', {})));
  const claim = useApiMutation(
    (client) => unwrap(client.POST('/api/v1/invitations/claim', { body: { token: token ?? '' } })),
    [key],
  );
  const claimed = useRef(false);
  useEffect(() => {
    if (token && !claimed.current) {
      claimed.current = true;
      claim.mutate(undefined);
    }
  }, [token, claim]);
  const accept = useApiMutation(
    (client, invitationId: string) =>
      unwrap(
        client.POST('/api/v1/invitations/{invitationId}/accept', {
          params: { path: { invitationId } },
        }),
      ),
    [key, ['projects']],
  );
  const decline = useApiMutation(
    (client, invitationId: string) =>
      unwrap(
        client.POST('/api/v1/invitations/{invitationId}/decline', {
          params: { path: { invitationId } },
        }),
      ),
    [key],
  );
  const waiting = (mine.data?.items ?? []).filter((i) => i.status === 'pending');
  const failed = claim.error ?? accept.error ?? decline.error;
  return (
    <YouFrame title="Invitations">
      {claim.isPending && <p className="muted">Opening your invite…</p>}
      {waiting.length === 0 && !mine.isPending && !claim.isPending && (
        <div className="empty">
          <b>No invitations waiting</b>
          <span>When someone invites you to a project, it shows up here.</span>
        </div>
      )}
      {waiting.map((i) => (
        <article className="inv-card" key={i.id}>
          <Avatar id={i.sentBy?.userId ?? i.id} url={i.sentBy?.avatarUrl ?? null} />
          <div>
            <b>{i.project.title}</b>
            <span>
              {i.sentBy?.displayName ?? 'An owner'} invited you · expires {when(i.expiresAt)}
            </span>
          </div>
          <div className="inv-acts">
            <button
              className="btn ghost sm"
              type="button"
              disabled={decline.isPending}
              onClick={() => decline.mutate(i.id)}
            >
              No thanks
            </button>
            <button
              className="btn accent sm"
              type="button"
              disabled={accept.isPending}
              onClick={() =>
                accept.mutate(i.id, {
                  onSuccess: () => void navigate(`/projects/${i.project.id}`),
                })
              }
            >
              Join the project
            </button>
          </div>
        </article>
      ))}
      {failed && <p className="help ws-err">{sayError(failed)}</p>}
    </YouFrame>
  );
}
