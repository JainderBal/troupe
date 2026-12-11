import { unwrap } from '../api/errors';
import { useApiQuery, useMe } from '../api/queries';
import { Avatar } from '../ui/avatar';
import { count, day } from '../ui/format';
import { YouFrame } from './you-frame';

/** Your credits: every project you shipped with a team, and the role you played. */
export function CreditsScreen() {
  const me = useMe();
  const credits = useApiQuery(['credits'], (client) =>
    unwrap(client.GET('/api/v1/me/credits', { params: { query: { limit: 50 } } })),
  );
  const items = credits.data?.items.filter((c) => !c.hidden) ?? [];
  return (
    <YouFrame title="Your credits">
      <div className="sp-wrap">
        <section className="cr-head">
          <Avatar id={me.data?.id ?? 'me'} size="lg" />
          <div>
            <h1>{me.data?.displayName}</h1>
            {me.data?.handle && <p className="muted">@{me.data.handle}</p>}
          </div>
        </section>
        <h2 className="cr-h">Projects you shipped</h2>
        {items.length === 0 && !credits.isPending && (
          <div className="empty">
            <b>No credits yet</b>
            <span>When a project you’re on ships, it shows up here with the role you played.</span>
          </div>
        )}
        {items.map((c) => (
          <section className="sp cr" key={c.id}>
            <div className="sp-fee">
              <span>
                <b>{c.projectTitle}</b>
                <br />
                <small className="muted">{c.roleTitle}</small>
              </span>
              <small className="muted">
                Released {day(c.releasedOn)}
                {c.backers > 0 && `, ${count(c.backers, 'backer', 'backers')}`}
                {c.buyers > 0 && `, ${count(c.buyers, 'buyer', 'buyers')}`}
              </small>
            </div>
          </section>
        ))}
      </div>
    </YouFrame>
  );
}
