import { useState } from 'react';
import { Link, NavLink, useParams } from 'react-router';
import { unwrap } from '../api/errors';
import { ifMatch } from '../api/project';
import { useApiMutation, useApiQuery, useMe, useProjects } from '../api/queries';
import { when } from '../ui/format';
import { Icon } from '../ui/icon';
import { sayError } from '../ui/say';
import { type Pick, pickOf } from '../ui/avatar';
import { AvatarPicker } from '../ui/avatar-picker';
import { Payouts } from './payouts';
import { AppHeader, Rail } from './workspace/frame';
import { NotificationSettings } from './notification-settings';

const SECTIONS = [
  ['profile', 'Profile', 'user-round'],
  ['notifications', 'Notifications', 'bell'],
  ['claude-code', 'Claude Code', 'square-terminal'],
  ['payouts', 'Payouts', 'wallet'],
] as const;

/** Your settings, in the workspace's frame. Each section has its own address. */
export function SettingsScreen() {
  const { section = 'profile' } = useParams();
  return (
    <section className="screen app on" id="s-app">
      <AppHeader />
      <Rail />
      <aside className="side" aria-label="Settings">
        <div className="side-proj set-top">
          <Link className="back" to="/">
            <Icon name="arrow-left" />
            Your projects
          </Link>
        </div>
        <div className="side-scroll">
          <nav className="nav" aria-label="Settings">
            {SECTIONS.map(([key, label, icon]) => (
              <NavLink key={key} to={`/settings/${key}`}>
                <Icon name={icon} />
                {label}
              </NavLink>
            ))}
          </nav>
        </div>
      </aside>
      <div className="main">
        <div className="view on" data-view="settings">
          <header className="vhead">
            <div className="grow">
              <h1>Settings</h1>
            </div>
          </header>
          <div className="feed">
            <div className="set">
              {section === 'claude-code' ? (
                <ClaudeCode />
              ) : section === 'notifications' ? (
                <NotificationSettings />
              ) : section === 'payouts' ? (
                <Payouts />
              ) : (
                <Profile />
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Profile() {
  const me = useMe();
  if (!me.data) return null;
  return (
    <>
      <ProfileForm key={me.data.version} me={me.data} />
      <AvatarSection key={`av${me.data.version}`} me={me.data} />
    </>
  );
}

function AvatarSection(props: {
  readonly me: {
    displayName: string;
    handle: string | null;
    avatarUrl: string | null;
    version: number;
  };
}) {
  const [pick, setPick] = useState<Pick | null>(pickOf(props.me.avatarUrl));
  const save = useApiMutation(
    (client) =>
      unwrap(
        client.PATCH('/api/v1/me/profile', {
          params: { header: ifMatch(props.me.version) },
          body: { avatar: pick && { ...pick } },
        }),
      ),
    [['me']],
  );
  return (
    <section className="set-sec set-avatar" aria-labelledby="set-avatar-h">
      <h2 id="set-avatar-h">Avatar</h2>
      <AvatarPicker
        name={props.me.displayName}
        handle={props.me.handle}
        pick={pick}
        onPick={setPick}
      />
      <div className="set-save">
        <span className="muted small" role="status">
          {save.isError ? sayError(save.error) : ''}
        </span>
        <button
          className="btn accent"
          type="button"
          disabled={save.isPending}
          onClick={() => save.mutate(undefined)}
        >
          Save the avatar
        </button>
      </div>
    </section>
  );
}

function ProfileForm(props: {
  readonly me: { displayName: string; handle: string | null; version: number };
}) {
  const [name, setName] = useState(props.me.displayName);
  const [handle, setHandle] = useState(props.me.handle ?? '');
  const save = useApiMutation(
    (client) =>
      unwrap(
        client.PATCH('/api/v1/me/profile', {
          params: { header: ifMatch(props.me.version) },
          body: {
            displayName: name.trim(),
            ...(handle.trim() ? { handle: handle.trim().replace(/^@/, '') } : {}),
          },
        }),
      ),
    [['me']],
  );
  return (
    <section className="set-sec" aria-labelledby="set-profile-h">
      <h2 id="set-profile-h">Profile</h2>
      <form
        className="set-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <div className="set-row in">
          <label className="set-l" htmlFor="set-name">
            Name
          </label>
          <div className="set-c">
            <input
              className="inp"
              id="set-name"
              maxLength={60}
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
        </div>
        <div className="set-row in">
          <label className="set-l" htmlFor="set-handle">
            Handle
          </label>
          <div className="set-c">
            <input
              className="inp"
              id="set-handle"
              maxLength={30}
              placeholder="@you"
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
            />
          </div>
        </div>
        <div className="set-save">
          <span className="muted small" role="status">
            {save.isSuccess ? 'Saved' : save.isError ? sayError(save.error) : ''}
          </span>
          <button className="btn accent" type="submit" disabled={save.isPending || !name.trim()}>
            Save
          </button>
        </div>
      </form>
    </section>
  );
}

export function ClaudeCode() {
  const projects = useProjects();
  const tokens = useApiQuery(['tokens'], (client) => unwrap(client.GET('/api/v1/me/tokens')));
  const [projectId, setProjectId] = useState('');
  const [command, setCommand] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const chosen = projectId || projects.data?.items[0]?.id || '';
  const connect = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/me/claude-code/connect', {
          body: { projectId: chosen, name: 'Claude Code' },
        }),
      ),
    [['tokens']],
  );
  const revoke = useApiMutation(
    (client, tokenId: string) =>
      unwrap(client.DELETE('/api/v1/me/tokens/{tokenId}', { params: { path: { tokenId } } })),
    [['tokens']],
  );
  const active = tokens.data?.items.filter((t) => t.status === 'active') ?? [];

  return (
    <section className="set-sec" aria-labelledby="set-cc-h">
      <h2 id="set-cc-h">Claude Code</h2>
      <div className="set-row">
        <span className="set-l">Connect</span>
        <div className="set-c">
          <p className="set-p">
            Your Claude Code gets a key for one project. Run the command once in a terminal; after
            that it can read the project, post in task threads and propose costs. It can’t approve
            anything or move money.
          </p>
          <div className="summary">
            <select
              className="inp"
              aria-label="Which project"
              value={chosen}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {projects.data?.items.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
            <button
              className="btn accent sm"
              type="button"
              disabled={!chosen || connect.isPending}
              onClick={() => connect.mutate(undefined, { onSuccess: (r) => setCommand(r.command) })}
            >
              Connect Claude Code
            </button>
          </div>
          {command && (
            <>
              <div className="cmd cmd-wide">
                <code>{command}</code>
                <button
                  className="btn xs"
                  type="button"
                  onClick={() =>
                    void navigator.clipboard.writeText(command).then(() => setCopied(true))
                  }
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p className="help">
                This is the only time the key shows. It works like a password: keep it to yourself.
              </p>
            </>
          )}
          {connect.isError && <p className="help ws-err">{sayError(connect.error)}</p>}
        </div>
      </div>
      <div className="set-row">
        <span className="set-l">Keys</span>
        <div className="set-c">
          {active.length === 0 ? (
            <p className="set-p">No keys yet.</p>
          ) : (
            active.map((t) => (
              <div className="conn" key={t.id}>
                <span className="dot" />
                <div>
                  {t.project?.title ?? 'Every project'}
                  <small>
                    {t.prefix}… {t.lastUsedAt ? `Last used ${when(t.lastUsedAt)}` : 'Not used yet'}
                  </small>
                </div>
                <button
                  className="btn xs ghost"
                  type="button"
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(t.id)}
                >
                  Turn off
                </button>
              </div>
            ))
          )}
        </div>
      </div>
      <p className="help set-note">
        Troupe never calls Claude. Your Claude Code runs on your own plan, on your own computer.
      </p>
    </section>
  );
}
