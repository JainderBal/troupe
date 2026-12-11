import { AuthPage } from './auth-page';

/** The API didn't answer, so the web app can't tell how to sign anyone in. */
export function Unreachable(props: {
  readonly apiUrl: string;
  readonly retrying: boolean;
  readonly retry: () => void;
}) {
  return (
    <AuthPage>
      <header className="ob-head">
        <h1>Troupe isn’t answering</h1>
        <p className="ob-lead">
          {import.meta.env.DEV ? (
            <>
              Nothing answers at <b>{props.apiUrl}</b>. Start the API with{' '}
              <code>corepack pnpm dev</code>, then try again.
            </>
          ) : (
            'It may be down for a moment. Try again in a minute.'
          )}
        </p>
      </header>
      <button
        className="btn accent block"
        type="button"
        onClick={props.retry}
        disabled={props.retrying}
      >
        {props.retrying ? 'Trying…' : 'Try again'}
      </button>
    </AuthPage>
  );
}
