import { type FormEvent, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { devName } from '../api/dev-users';
import { safeNext } from '../api/next';
import { devUsers, useDevUsers, useSession } from '../api/session';
import { AuthPage, Splash } from './auth-page';
import { ClerkSignIn } from './clerk-sign-in';

/** Sign in, then go back where you were going (`?next=`). */
export function SignInScreen() {
  const { mode, who } = useSession();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  if (who === undefined) return <Splash />;
  if (who !== null) return <Navigate to={next} replace />;
  return <AuthPage>{mode === 'dev' ? <DevSignIn /> : <ClerkSignIn next={next} />}</AuthPage>;
}

/**
 * The person switcher: with the API in development sign-in, you pick who you are by name. Each
 * name is its own person, made the first time it signs in, and each tab can be someone else.
 */
function DevSignIn() {
  const { known } = useDevUsers();
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = devName(typed);
    if (!name) {
      setProblem(
        typed.trim()
          ? 'Use letters, digits, dots, dashes or underscores, starting with a letter or a digit.'
          : 'Type a name, like maya.',
      );
      return;
    }
    devUsers().signInAs(name);
  };

  return (
    <>
      <header className="ob-head">
        <h1 id="ob-h">Who are you?</h1>
        <p className="ob-lead">
          Development sign-in: pick anyone by name. Nothing is checked, so it only works on your own
          computer.
        </p>
      </header>
      <div className="ob-auth">
        {known.length > 0 && (
          <>
            <ul className="dev-people" aria-label="Signed in on this browser before">
              {known.map((name) => (
                <li key={name}>
                  <button
                    className="btn line block"
                    type="button"
                    onClick={() => devUsers().signInAs(name)}
                  >
                    {name}
                  </button>
                </li>
              ))}
            </ul>
            <p className="ob-or">
              <span>or</span>
            </p>
          </>
        )}
        <form className="ob-form" noValidate onSubmit={submit}>
          <div className="field">
            <label htmlFor="dev-name">Name</label>
            <input
              className="inp"
              id="dev-name"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="maya"
              value={typed}
              onChange={(event) => {
                setTyped(event.target.value);
                setProblem(null);
              }}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'dev-name-err' : undefined}
            />
            {problem && (
              <p className="help ob-bad" id="dev-name-err">
                {problem}
              </p>
            )}
          </div>
          <button className="btn accent block" type="submit">
            Continue
          </button>
        </form>
      </div>
      <p className="ob-fine">Each tab can be someone else, so two windows can be two people.</p>
    </>
  );
}
