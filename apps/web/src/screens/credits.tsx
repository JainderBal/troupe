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
        <div className="cr-badges">
          {items.map((c) => {
            const body = (
              <>
                <span className="cr-badge-mark" aria-hidden="true">
                  {c.projectTitle.charAt(0).toUpperCase()}
                </span>
                <span className="cr-badge-t">
                  <b>{c.projectTitle}</b>
                  <small>
                    {c.roleTitle} · {day(c.releasedOn)}
                  </small>
                  {(c.backers > 0 || c.buyers > 0) && (
                    <small>
                      {[
                        c.backers > 0 && count(c.backers, 'backer', 'backers'),
                        c.buyers > 0 && count(c.buyers, 'buyer', 'buyers'),
                      ]
                        .filter(Boolean)
                        .join(', ')}{' '}
                      through your link
                    </small>
                  )}
                </span>
              </>
            );
            // The project's page, with your own link, while it's open.
            return c.pageUrl ? (
              <a className="cr-badge" key={c.id} href={c.pageUrl}>
                {body}
              </a>
            ) : (
              <div className="cr-badge" key={c.id} title="This project's page is closed">
                {body}
              </div>
            );
          })}
        </div>
      </div>
    </YouFrame>
  );
}
