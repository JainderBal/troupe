import { type FormEvent, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { unwrap } from '../api/errors';
import { ifMatch } from '../api/project';
import { safeNext } from '../api/next';
import { useApiMutation, useMe, useProjects } from '../api/queries';
import { AvatarPicker } from '../ui/avatar-picker';
import { type Pick, pickOf } from '../ui/avatar';
import { sayError } from '../ui/say';
import { AuthPage } from './auth-page';
import { ClaudeCode } from './settings';

const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 30);

/** Where onboarding ends: back to what you came to do. */
const DONE: readonly [RegExp, string][] = [
  [/^\/p\/[^?]+\?apply=/, 'Send your application'],
  [/^\/p\//, 'Back to the project page'],
  [/^\/new/, 'Pitch your project'],
  [/^\/invitations/, 'Accept the invite'],
  [/^\/projects\//, 'Open the project'],
];

/** The first sign-in: your name and handle, your drawn avatar, and (on a team) your Claude Code. */
export function WelcomeScreen() {
  const me = useMe();
  const projects = useProjects();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const steps = [
    'name',
    'avatar',
    ...((projects.data?.items.length ?? 0) > 0 ? ['claude'] : []),
  ] as const;
  const [at, setAt] = useState(0);
  const [name, setName] = useState<string | null>(null);
  const [handle, setHandle] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick | null | undefined>(undefined);
  const save = useApiMutation(
    (client, body: { displayName?: string; handle?: string; avatar?: Pick | null }) =>
      unwrap(
        client.PATCH('/api/v1/me/profile', {
          params: { header: ifMatch(me.data?.version ?? 0) },
          body:
            body.avatar === undefined
              ? body
              : { ...body, avatar: body.avatar && { ...body.avatar } },
        }),
      ),
    [['me']],
  );
  if (!me.data) return <AuthPage>{null}</AuthPage>;
  const shownName = name ?? me.data.displayName;
  const shownHandle = handle ?? me.data.handle ?? slug(shownName);
  const shownPick = pick === undefined ? pickOf(me.data.avatarUrl) : pick;
  const last = at === steps.length - 1;
  const doneLabel = DONE.find(([re]) => re.test(next))?.[1] ?? 'Go to Troupe';
  const go = () => {
    if (last) void navigate(next, { replace: true });
    else {
      setAt(at + 1);
      window.scrollTo(0, 0);
    }
  };
  const head = (title: string, lead: string) => (
    <header className="ob-head">
      <p className="ob-step">
        Step {at + 1} of {steps.length}
      </p>
      <h1 id="ob-h">{title}</h1>
      <p className="ob-lead">{lead}</p>
    </header>
  );
  const foot = (onNext?: () => void, disabled = false) => (
    <div className="ob-foot">
      {at > 0 && (
        <button className="btn ghost" type="button" onClick={() => setAt(at - 1)}>
          Back
        </button>
      )}
      <button
        className="btn accent"
        type={onNext ? 'button' : 'submit'}
        disabled={disabled || save.isPending}
        onClick={onNext}
      >
        {last ? doneLabel : 'Continue'}
      </button>
    </div>
  );
  const step = steps[at];
  return (
    <AuthPage
      wide={step === 'avatar'}
      aside={<span className="ob-who">Signed in as {me.data.email ?? me.data.displayName}</span>}
    >
      {step === 'name' && (
        <form
          className="ob-form"
          noValidate
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            save.mutate(
              { displayName: shownName.trim(), handle: shownHandle.trim().replace(/^@/, '') },
              { onSuccess: go },
            );
          }}
        >
          {head(
            'What should people call you?',
            'Your team sees your name. People invite you by your handle.',
          )}
          <div className="field">
            <label htmlFor="ob-name">Name</label>
            <input
              className="inp"
              id="ob-name"
              autoComplete="name"
              maxLength={60}
              value={shownName}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="ob-handle">Handle</label>
            <div className="ob-at">
              <span aria-hidden="true">@</span>
              <input
                className="inp"
                id="ob-handle"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={30}
                value={shownHandle}
                onChange={(e) => setHandle(e.target.value)}
              />
            </div>
            <p className={save.isError ? 'help ob-say bad' : 'help ob-say'}>
              {save.isError
                ? sayError(save.error)
                : '3 to 30 letters, digits, underscores and dots.'}
            </p>
          </div>
          {foot(undefined, !shownName.trim() || shownHandle.trim().length < 3)}
        </form>
      )}
      {step === 'avatar' && (
        <>
          {head(
            'Pick your avatar',
            'Everyone in your projects sees it, with its sentence. You can change it any time.',
          )}
          <AvatarPicker name={shownName} handle={shownHandle} pick={shownPick} onPick={setPick} />
          {save.isError && <p className="help ob-say bad">{sayError(save.error)}</p>}
          {foot(() => save.mutate({ avatar: shownPick }, { onSuccess: go }))}
        </>
      )}
      {step === 'claude' && (
        <>
          {head(
            'Connect your Claude Code',
            'It works on your tasks from this computer, on your own Claude plan. You do this once per project.',
          )}
          <div className="set ob-cc-set">
            <ClaudeCode />
          </div>
          {foot(go)}
        </>
      )}
    </AuthPage>
  );
}
