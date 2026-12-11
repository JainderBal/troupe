import { HandleSSOCallback, useSignIn, useSignUp } from '@clerk/react';
import { type FormEvent, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { type ClerkFailure, hasCode, sayFailure } from '../api/clerk-failures';
import { safeNext, signInPath, whyYouCame } from '../api/next';
import { AuthPage } from './auth-page';

/** Where a finished sign-in goes, as Clerk asks: its decorated URL may be on another host. */
function useGoTo() {
  const navigate = useNavigate();
  return (url: string) => {
    if (url.startsWith('http')) window.location.assign(url);
    else void navigate(url, { replace: true });
  };
}

type Step =
  | { readonly at: 'start' }
  | { readonly at: 'code'; readonly email: string; readonly isNew: boolean };

const SSO_PROBLEM =
  'That account needs a step this page can’t do yet. Try an email code instead, or another account.';

/**
 * Troupe's own sign-in on Clerk's hooks, as the onboarding design draws it: Google, Apple or a code
 * by email. The same buttons make an account for someone new, so there's no separate sign-up.
 */
export function ClerkSignIn(props: { readonly next: string }) {
  const { next } = props;
  const { signIn, fetchStatus } = useSignIn();
  const { signUp } = useSignUp();
  const goTo = useGoTo();
  const location = useLocation();
  const [step, setStep] = useState<Step>({ at: 'start' });
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(
    (location.state as { sso?: string } | null)?.sso ? SSO_PROBLEM : null,
  );
  const [waiting, setWaiting] = useState(false);
  const busy = waiting || fetchStatus === 'fetching';

  const fail = (failure: ClerkFailure) => {
    setProblem(sayFailure(failure));
    setWaiting(false);
  };

  const finish = async (resource: typeof signIn | typeof signUp) => {
    const { error } = await resource.finalize({
      navigate: ({ decorateUrl }) => goTo(decorateUrl(next)),
    });
    if (error) fail(error);
  };

  const withProvider = async (strategy: 'oauth_google' | 'oauth_apple') => {
    setWaiting(true);
    setProblem(null);
    const origin = window.location.origin;
    const { error } = await signIn.sso({
      strategy,
      redirectUrl: `${origin}${next}`,
      redirectCallbackUrl: `${origin}/sso-callback?next=${encodeURIComponent(next)}`,
    });
    // Without an error, the browser is on its way to Google or Apple.
    if (error) fail(error);
  };

  const sendCode = async (event: FormEvent) => {
    event.preventDefault();
    const address = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setProblem('Enter your email, like you@example.com.');
      return;
    }
    setWaiting(true);
    setProblem(null);
    const sent = await signIn.emailCode.sendCode({ emailAddress: address });
    if (!sent.error) {
      setStep({ at: 'code', email: address, isNew: false });
      setWaiting(false);
      return;
    }
    if (!hasCode(sent.error, 'form_identifier_not_found')) return fail(sent.error);
    // Nobody has that address yet: the same step makes their account.
    const made = await signUp.create({ emailAddress: address });
    if (made.error) return fail(made.error);
    const mailed = await signUp.verifications.sendEmailCode();
    if (mailed.error) return fail(mailed.error);
    setStep({ at: 'code', email: address, isNew: true });
    setWaiting(false);
  };

  const verify = async (event: FormEvent) => {
    event.preventDefault();
    if (step.at !== 'code') return;
    const digits = code.replace(/\D/g, '');
    if (digits.length !== 6) {
      setProblem('Enter the 6-digit code from the email.');
      return;
    }
    setWaiting(true);
    setProblem(null);
    if (step.isNew) {
      const { error } = await signUp.verifications.verifyEmailCode({ code: digits });
      if (error) return fail(error);
      if (signUp.status === 'complete') return finish(signUp);
    } else {
      const { error } = await signIn.emailCode.verifyCode({ code: digits });
      if (error) return fail(error);
      if (signIn.status === 'complete') return finish(signIn);
    }
    setProblem('Signing in needs a step this page can’t do yet. Try Google or Apple instead.');
    setWaiting(false);
  };

  const resend = async () => {
    setProblem(null);
    const { error } =
      step.at === 'code' && step.isNew
        ? await signUp.verifications.sendEmailCode()
        : await signIn.emailCode.sendCode();
    if (error) fail(error);
  };

  if (step.at === 'code') {
    return (
      <>
        <header className="ob-head">
          <h1 id="ob-h">Check your email</h1>
          <p className="ob-lead">
            A 6-digit code is on its way to <b>{step.email}</b>. It works for 10 minutes.
          </p>
        </header>
        <form className="ob-form" noValidate onSubmit={(event) => void verify(event)}>
          <div className="field">
            <label htmlFor="ob-code">Code</label>
            <input
              className="inp ob-code"
              id="ob-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(event) => {
                setCode(event.target.value);
                setProblem(null);
              }}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'ob-code-err' : undefined}
            />
            {problem && (
              <p className="help ob-bad" id="ob-code-err" role="alert">
                {problem}
              </p>
            )}
          </div>
          <button className="btn accent block" type="submit" disabled={busy}>
            Continue
          </button>
        </form>
        <p className="ob-alt">
          <button className="ob-text" type="button" onClick={() => void resend()} disabled={busy}>
            Send a new code
          </button>
          <span aria-hidden="true">·</span>
          <button
            className="ob-text"
            type="button"
            onClick={() => {
              setStep({ at: 'start' });
              setCode('');
              setProblem(null);
            }}
          >
            Use another email
          </button>
        </p>
      </>
    );
  }

  return (
    <>
      <header className="ob-head">
        <h1 id="ob-h">{whyYouCame(next).title}</h1>
        <p className="ob-lead">{whyYouCame(next).lead}</p>
      </header>
      <div className="ob-auth">
        <p className="ob-ask">New to Troupe? The same buttons make your account.</p>
        <button
          className="btn line block"
          type="button"
          disabled={busy}
          onClick={() => void withProvider('oauth_google')}
        >
          Continue with Google
        </button>
        <button
          className="btn line block"
          type="button"
          disabled={busy}
          onClick={() => void withProvider('oauth_apple')}
        >
          Continue with Apple
        </button>
        <p className="ob-or">
          <span>or</span>
        </p>
        <form className="ob-form" noValidate onSubmit={(event) => void sendCode(event)}>
          <div className="field">
            <label htmlFor="ob-email">Email</label>
            <input
              className="inp"
              id="ob-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="you@example.com"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setProblem(null);
              }}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'ob-email-err' : undefined}
            />
            {problem && (
              <p className="help ob-bad" id="ob-email-err" role="alert">
                {problem}
              </p>
            )}
          </div>
          <button className="btn accent block" type="submit" disabled={busy}>
            Continue with email
          </button>
        </form>
      </div>
      {/* Clerk's bot check, when the instance asks for one, draws itself here. */}
      <div id="clerk-captcha" />
      <p className="ob-fine">By continuing, you agree to Troupe’s Terms and Privacy policy.</p>
    </>
  );
}

/** Where Google and Apple send people back to. Clerk finishes the sign-in or the new account. */
export function SsoCallback() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const goTo = useGoTo();
  const next = safeNext(params.get('next'));
  const back = () =>
    void navigate(signInPath(next), { replace: true, state: { sso: 'incomplete' } });
  return (
    <AuthPage>
      <header className="ob-head">
        <h1 id="ob-h">Signing you in…</h1>
      </header>
      <HandleSSOCallback
        navigateToApp={({ decorateUrl }) => goTo(decorateUrl(next))}
        navigateToSignIn={back}
        navigateToSignUp={back}
      />
    </AuthPage>
  );
}
