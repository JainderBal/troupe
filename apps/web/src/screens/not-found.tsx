import { Link } from 'react-router';
import { AuthPage } from './auth-page';

export function NotFound() {
  return (
    <AuthPage>
      <header className="ob-head">
        <h1>There’s nothing here</h1>
        <p className="ob-lead">The link may be old, or missing a part.</p>
      </header>
      <Link className="btn line block" to="/">
        Your projects
      </Link>
    </AuthPage>
  );
}
