import { Link } from 'react-router';
import { unwrap } from '../api/errors';
import { useApiQuery } from '../api/queries';
import { Icon } from '../ui/icon';

export function useUnreadCount() {
  return useApiQuery(['notifications', 'unread'], (client) =>
    unwrap(client.GET('/api/v1/me/notifications/unread-count')),
  );
}

export function Bell() {
  const unread = useUnreadCount();
  const count = unread.data?.count ?? 0;
  return (
    <Link
      className="ibtn nt-bell"
      to="/notifications"
      aria-label={count ? `Notifications, ${count} unread` : 'Notifications'}
    >
      <Icon name="bell" />
      {count > 0 && <span className="nt-dot">{count > 9 ? '9+' : count}</span>}
    </Link>
  );
}
