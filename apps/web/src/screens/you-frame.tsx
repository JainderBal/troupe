import type { ReactNode } from 'react';
import { Link, NavLink } from 'react-router';
import { Icon } from '../ui/icon';
import { AppHeader, Rail } from './workspace/frame';

/** Your own pages (notifications, credits) in the workspace's frame. */
export function YouFrame(props: {
  readonly title: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="screen app on" id="s-app">
      <AppHeader />
      <Rail />
      <aside className="side" aria-label="You">
        <div className="side-proj set-top">
          <Link className="back" to="/">
            <Icon name="arrow-left" />
            Your projects
          </Link>
        </div>
        <div className="side-scroll">
          <nav className="nav" aria-label="You">
            <NavLink to="/notifications">
              <Icon name="bell" />
              Notifications
            </NavLink>
            <NavLink to="/invitations">
              <Icon name="mail" />
              Invitations
            </NavLink>
            <NavLink to="/credits">
              <Icon name="award" />
              Your credits
            </NavLink>
            <NavLink to="/settings/profile">
              <Icon name="settings" />
              Settings
            </NavLink>
          </nav>
        </div>
      </aside>
      <div className="main">
        <div className="view on">
          <header className="vhead">
            <div className="grow">
              <h1>{props.title}</h1>
            </div>
            {props.action}
          </header>
          <div className="feed">{props.children}</div>
        </div>
      </div>
    </section>
  );
}
