import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Mark } from '../ui/mark';

/** The sign-in pages: the top bar with the logo, and one narrow column, as in onboarding. */
export function AuthPage(props: {
  readonly children: ReactNode;
  readonly aside?: ReactNode;
  readonly wide?: boolean;
}) {
  return (
    <section className="screen on" id="s-welcome">
      <div className="pg-bar">
        <nav className="pg-nav" aria-label="Troupe">
          <Link className="brand" to="/">
            <Mark />
            troupe
          </Link>
          <span className="grow" />
          {props.aside}
        </nav>
      </div>
      <main className={props.wide ? 'ob wide' : 'ob'}>{props.children}</main>
    </section>
  );
}

/** While the web app finds out who is signed in. */
export function Splash() {
  return (
    <div className="splash" role="status" aria-label="Loading">
      <Mark />
    </div>
  );
}
