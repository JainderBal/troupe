import type { components } from '@troupe/client';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { unwrap } from '../../api/errors';
import {
  pagePath,
  useApplications,
  useMembers,
  usePermissions,
  usePitchPage,
  useRoles,
} from '../../api/project';
import { useApiMutation, useApiQuery, useMe } from '../../api/queries';
import { Avatar } from '../../ui/avatar';
import { videoPlatform } from '../../ui/prose';
import { sayError } from '../../ui/say';
import { useWorkspace } from './frame';
import { TeamInvites } from './invites';
import { copyText } from '../../ui/copy';

type Application = components['schemas']['ApplicationReview'];

const ROLE = { owner: 'Owner', member: 'Member', joining: 'Joining' } as const;

/** Everyone in the project, inviting more, and your own place in it. */
export function PeopleView() {
  const { project } = useWorkspace();
  const members = useMembers(project.id);
  const permissions = usePermissions(project.id);
  const can = (action: string) => permissions.data?.actions.some((a) => a === action) ?? false;
  const roles = useRoles(project.id);
  const me = useMe();
  const roleTitle = (roleId: string | null) =>
    roles.data?.items.find((r) => r.id === roleId)?.title;

  return (
    <div className="view on" data-view="people">
      <header className="vhead">
        <div className="grow">
          <h1>People</h1>
        </div>
        <span className="vcount">{members.data?.items.length ?? ''}</span>
      </header>
      <div className="feed">
        <div className="pp ws-pp">
          {(can('invite.create') || can('invite.suggest')) && (
            <section className="ws-sec" aria-labelledby="invite-h">
              <div className="lbl">
                <h2 id="invite-h">Invite someone</h2>
              </div>
              <TeamInvites projectId={project.id} canSend={can('invite.create')} />
            </section>
          )}
          <section className="ws-sec" aria-labelledby="members-h">
            <div className="lbl">
              <h2 id="members-h">In the project</h2>
            </div>
            <div className="cast">
              {members.data?.items.map((m) => (
                <div className="cast-card" key={m.id}>
                  <Avatar id={m.userId} url={m.avatarUrl} size="lg" />
                  <b>{m.displayName}</b>
                  <span>
                    {roleTitle(m.roleId) ?? ROLE[m.role]}
                    {m.handle ? ` · @${m.handle}` : ''}
                  </span>
                  <small className="muted">
                    {m.payoutReady === true
                      ? 'Payouts set up'
                      : m.payoutReady === false
                        ? 'No payout account yet'
                        : ROLE[m.role]}
                  </small>
                </div>
              ))}
            </div>
          </section>
          {me.data && <Mine projectId={project.id} title={project.title} />}
        </div>
      </div>
    </div>
  );
}

/** For owners: the applications waiting for an answer, then the ones already answered. */
export function ApplicationsView() {
  const { project } = useWorkspace();
  const permissions = usePermissions(project.id);
  const can = (action: string) => permissions.data?.actions.some((a) => a === action) ?? false;
  const applications = useApplications(project.id, can('application.read'));
  const items = applications.data?.items ?? [];
  const waiting = items.filter((a) => a.status === 'open');
  const answered = items.filter((a) => a.status === 'accepted' || a.status === 'declined');
  return (
    <div className="view on" data-view="applications">
      <header className="vhead">
        <div className="grow">
          <h1>Applications</h1>
        </div>
        <span className="vcount">{waiting.length > 0 ? `${waiting.length} waiting` : ''}</span>
      </header>
      <div className="feed">
        <div className="pp ws-pp">
          {permissions.isSuccess && !can('application.read') ? (
            <p className="muted">Only the project’s owners see applications.</p>
          ) : (
            <section className="ws-sec" aria-labelledby="apps-h">
              <div className="lbl">
                <h2 id="apps-h">Waiting for an answer</h2>
                <span className="count">{waiting.length}</span>
              </div>
              {applications.isSuccess && waiting.length === 0 && (
                <div className="empty">
                  {answered.length > 0 ? (
                    <>
                      <b>Nobody’s waiting</b>
                      <span>You’ve answered everyone. New applications show up here.</span>
                    </>
                  ) : (
                    <>
                      <b>No applications yet</b>
                      <span>
                        Each one shows up here. Share your page’s link to bring people in.
                      </span>
                    </>
                  )}
                </div>
              )}
              {waiting.map((a) => (
                <ApplicationCard
                  key={a.id}
                  projectId={project.id}
                  application={a}
                  canDecide={can('application.decide')}
                />
              ))}
            </section>
          )}
          {answered.length > 0 && (
            <section className="ws-sec" aria-labelledby="answered-h">
              <div className="lbl">
                <h2 id="answered-h">Answered</h2>
                <span className="count">{answered.length}</span>
              </div>
              {answered.map((a) => (
                <div className="member ws-answered" key={a.id}>
                  <Avatar id={a.applicant.userId} url={a.applicant.avatarUrl} />
                  <div>
                    <b>{a.applicant.displayName}</b>
                    <span>{a.role.title}</span>
                  </div>
                  <span className="chip">
                    {a.status === 'accepted' ? 'On the team' : 'Declined'}
                  </span>
                </div>
              ))}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

/** For owners: open the project page, copy its link, or see it. */
export function PageView() {
  const { project } = useWorkspace();
  const permissions = usePermissions(project.id);
  const canOpen = permissions.data?.actions.some((a) => a === 'page.open') ?? false;
  const page = usePitchPage(project.id);
  return (
    <div className="view on" data-view="page">
      <header className="vhead">
        <div className="grow">
          <h1>Project page</h1>
        </div>
      </header>
      <div className="feed">
        <div className="pp ws-pp">
          {canOpen ? (
            <PageLink projectId={project.id} />
          ) : page.data?.status === 'open' && page.data.url ? (
            <Link className="btn sm accent" to={pagePath(page.data.url)}>
              See the page
            </Link>
          ) : (
            <p className="muted">The owners haven’t opened the page yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}

/** Your own place in the project: show yourself on the page, or leave. */
function Mine(props: { readonly projectId: string; readonly title: string }) {
  const { projectId } = props;
  const navigate = useNavigate();
  const mine = useApiQuery(['project', projectId, 'members', 'me'], (client) =>
    unwrap(
      client.GET('/api/v1/projects/{projectId}/members/me', { params: { path: { projectId } } }),
    ),
  );
  const show = useApiMutation(
    (client, showOnPage: boolean) =>
      unwrap(
        client.PATCH('/api/v1/projects/{projectId}/members/me', {
          params: { path: { projectId } },
          body: { showOnPage },
        }),
      ),
    [['project', projectId]],
  );
  const [leaving, setLeaving] = useState(false);
  const [typed, setTyped] = useState('');
  const leave = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/leave', { params: { path: { projectId } } }),
      ),
    [['projects']],
  );
  if (!mine.data) return null;
  return (
    <section className="ws-sec" aria-labelledby="mine-h">
      <div className="lbl">
        <h2 id="mine-h">You</h2>
      </div>
      <label className="pp-toggle">
        <input
          type="checkbox"
          checked={mine.data.showOnPage}
          disabled={show.isPending}
          onChange={(e) => show.mutate(e.target.checked)}
        />
        Show me on the project page
      </label>
      {!leaving ? (
        <button className="linkish" type="button" onClick={() => setLeaving(true)}>
          Leave the project
        </button>
      ) : (
        <div className="pp-leave">
          <b>Leave {props.title}?</b>
          <p>
            You lose access to the chat, the board and the files. If you’re the last owner, make
            someone else an owner first. Type the project’s name to confirm.
          </p>
          <input
            className="inp"
            aria-label="The project's name"
            placeholder={props.title}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          <div className="cf-row">
            <button className="btn ghost" type="button" onClick={() => setLeaving(false)}>
              Stay
            </button>
            <button
              className="btn danger"
              type="button"
              disabled={typed.trim() !== props.title || leave.isPending}
              onClick={() =>
                leave.mutate(undefined, { onSuccess: () => void navigate('/projects') })
              }
            >
              Leave the project
            </button>
          </div>
        </div>
      )}
      {(show.error ?? leave.error) && (
        <p className="help ws-err">{sayError(show.error ?? leave.error)}</p>
      )}
    </section>
  );
}

export function PageLink(props: { readonly projectId: string }) {
  const page = usePitchPage(props.projectId);
  const [copied, setCopied] = useState(false);
  const open = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/page/open', {
          params: { path: { projectId: props.projectId } },
        }),
      ),
    [['project', props.projectId]],
  );
  if (!page.data) return null;
  if (page.data.status !== 'open' || !page.data.url) {
    return (
      <section className="ws-sec">
        <div className="lbl">
          <h2>Project page</h2>
        </div>
        <p className="muted">
          Nobody can see the page until you open it. After that, only people with the link can.
        </p>
        <button
          className="btn accent sm"
          type="button"
          disabled={open.isPending}
          onClick={() => open.mutate(undefined)}
        >
          Open the page
        </button>
        {open.isError && <p className="help ws-err">{sayError(open.error)}</p>}
      </section>
    );
  }
  const url = page.data.url;
  return (
    <section className="ws-sec">
      <div className="field">
        <span className="lbl">Your page is open. Anyone with this link can see it:</span>
        <div className="linkbox">
          <code>{url.replace(/^https?:\/\//, '')}</code>
          <button
            className="btn sm accent"
            type="button"
            onClick={() => void copyText(url).then(setCopied)}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
      <Link className="btn sm ghost" to={pagePath(url)}>
        See the page
      </Link>
    </section>
  );
}

function ApplicationCard(props: {
  readonly projectId: string;
  readonly application: Application;
  readonly canDecide: boolean;
}) {
  const roles = useRoles(props.projectId);
  const questions =
    roles.data?.items.find((r) => r.id === props.application.role.id)?.questions ?? [];
  const { application: a, projectId } = props;
  const refresh = [['project', projectId]] as const;
  const accept = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/applications/{applicationId}/accept', {
          params: { path: { projectId, applicationId: a.id } },
        }),
      ),
    refresh,
  );
  const decline = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/applications/{applicationId}/decline', {
          params: { path: { projectId, applicationId: a.id } },
          body: {},
        }),
      ),
    refresh,
  );
  const busy = accept.isPending || decline.isPending;
  const failed = accept.error ?? decline.error;
  return (
    <article className="ws-app">
      <div className="member">
        <Avatar id={a.applicant.userId} url={a.applicant.avatarUrl} />
        <div>
          <b>{a.applicant.displayName}</b>
          <span>
            {a.role.title}
            {a.referrer ? `, through ${a.referrer.displayName}’s link` : ''}
          </span>
        </div>
      </div>
      {a.videoUrl && (
        <a className="ws-video" href={a.videoUrl} target="_blank" rel="noreferrer">
          Watch a video of their work
          {videoPlatform(a.videoUrl) ? ` on ${videoPlatform(a.videoUrl)}` : ''}
        </a>
      )}
      {a.answers.map((answer, i) => (
        <div className="ws-answer" key={i}>
          {questions[i] && <b>{questions[i]}</b>}
          <p>{answer}</p>
        </div>
      ))}
      {a.sampleLinks.length > 0 && (
        <div className="summary">
          {a.sampleLinks.map((link) => (
            <a className="chip" key={link} href={link} target="_blank" rel="noreferrer">
              {link.replace(/^https:\/\/(www\.)?/, '').slice(0, 36)}
            </a>
          ))}
        </div>
      )}
      {props.canDecide && (
        <div className="summary">
          <button
            className="btn accent sm"
            type="button"
            disabled={busy}
            onClick={() => accept.mutate(undefined)}
          >
            Add to the team
          </button>
          <button
            className="btn ghost sm"
            type="button"
            disabled={busy}
            onClick={() => decline.mutate(undefined)}
          >
            Not this time
          </button>
        </div>
      )}
      {failed && <p className="help ws-err">{sayError(failed)}</p>}
    </article>
  );
}
