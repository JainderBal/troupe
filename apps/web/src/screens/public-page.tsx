import type { components } from '@troupe/client';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { unwrap } from '../api/errors';
import { signInPath } from '../api/next';
import { useMyApplications, usePublicPage } from '../api/project';
import { PageMoney } from './page-money';
import { useApiMutation, useMe, useProjects } from '../api/queries';
import { useSession } from '../api/session';
import { Avatar } from '../ui/avatar';
import { count } from '../ui/format';
import { Icon } from '../ui/icon';
import { Mark } from '../ui/mark';
import { adultsOnly, payText } from '../ui/pay';
import { Prose, videoPlatform } from '../ui/prose';
import { sayError } from '../ui/say';

type PublicPage = components['schemas']['PublicPage'];
type PageRole = components['schemas']['PageRole'];

/** A project's page, for anyone with its link: the pitch, who's in, and the roles to apply for. */
export function PublicPageScreen() {
  const { token = '' } = useParams();
  const [search] = useSearchParams();
  const page = usePublicPage(token, search.get('ref'));

  return (
    <section className="screen on" id="s-page">
      <PageBar />
      {page.isPending ? (
        <p className="muted ws-state">Loading…</p>
      ) : page.isError ? (
        <div className="empty ws-state">
          <b>This page isn’t open</b>
          <span>
            {sayError(page.error, 'The link may be old. Ask whoever sent it for a new one.')}
          </span>
        </div>
      ) : (
        <Page token={token} page={page.data} />
      )}
    </section>
  );
}

export function PageBar() {
  const { who } = useSession();
  const me = useMe();
  return (
    <div className="pg-bar">
      <nav className="pg-nav" aria-label="Troupe">
        <Link className="brand" to="/">
          <Mark />
          troupe
        </Link>
        <span className="grow" />
        <Link className="pg-link" to="/new">
          Pitch a project
        </Link>
        {who ? (
          <Link className="btn line sm" to="/">
            {me.data?.displayName ?? 'Your projects'}
          </Link>
        ) : (
          <Link className="btn line sm" to={signInPath(location.pathname)}>
            Sign in
          </Link>
        )}
      </nav>
    </div>
  );
}

function Page(props: { readonly token: string; readonly page: PublicPage }) {
  const { page, token } = props;
  const { who } = useSession();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const open = page.roles.filter((r) => r.slotsLeft > 0);
  const [selected, setSelected] = useState(search.get('apply') ?? open[0]?.id ?? '');
  const [applyAsked, setApplying] = useState(!!search.get('apply') && !!who);
  const mine = useMyApplications();
  const myApp = who
    ? mine.data?.items.find((a) => a.project.title === page.title && a.status !== 'withdrawn')
    : undefined;
  // The page doesn't say who's on it, so the viewer's own projects do: owners and members can't apply.
  const projects = useProjects();
  const me = useMe();
  const onTeam = who ? projects.data?.items.find((p) => p.title === page.title) : undefined;
  const role = open.find((r) => r.id === selected) ?? open[0];
  // Back from sign-in with ?apply=, someone new is sent to onboarding first.
  const needsWelcome = !!me.data && !me.data.handle;
  useEffect(() => {
    if (applyAsked && needsWelcome) {
      void navigate(`/welcome?next=${encodeURIComponent(`/p/${token}?apply=${selected}`)}`, {
        replace: true,
      });
    }
  }, [applyAsked, needsWelcome, navigate, token, selected]);
  const applying = applyAsked && !!me.data && !needsWelcome;
  const spots = open.reduce((n, r) => n + r.slotsLeft, 0);
  const team = [...page.owners, ...page.members];

  return (
    <article className="pg">
      <header className="pg-head">
        <h1 className="pg-title">{page.title}</h1>
      </header>
      <div className="pg-grid">
        <div className="pg-main">
          {!page.pitchVideoUrl && (
            <div className="novid">
              <b>The pitch video is on its way</b>
              <span>
                {page.owners[0]?.displayName ?? 'The organizer'} is adding it soon. You can read the
                story and apply now.
              </span>
            </div>
          )}
          {page.pitchVideoUrl && (
            <a className="ws-pitch" href={page.pitchVideoUrl} target="_blank" rel="noreferrer">
              <span className="ws-play">
                <Icon name="play" />
              </span>
              <span>
                <b>Watch the pitch</b>
                <span>{videoPlatform(page.pitchVideoUrl) ?? 'Video'}</span>
              </span>
            </a>
          )}
          <div className="org">
            {page.owners.map((o) => (
              <span className="ws-org" key={o.displayName}>
                <Avatar id={o.displayName} url={o.avatarUrl} />
                Pitched by <b>{o.displayName}</b>
              </span>
            ))}
          </div>
          <section className="sec sec-about">
            <h2>About</h2>
            <Prose text={page.description} />
          </section>
          <section className="sec sec-cast" aria-labelledby="cast-h">
            <div className="sec-h">
              <h2 id="cast-h">Already in</h2>
              <span>{count(spots, 'spot')} open</span>
            </div>
            <ul className="team">
              {team.map((p, i) => (
                <li key={i}>
                  <Avatar id={p.displayName} url={p.avatarUrl} size="lg" />
                  <div className="nm">
                    <div className="nm-t">
                      <b>{p.displayName}</b>
                    </div>
                    <span>{i < page.owners.length ? 'Organizer' : 'Member'}</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <aside className="pg-aside" aria-label="Join this project">
          <PageMoney token={token} page={page} />
          <section className="tix" aria-labelledby="tix-h">
            <div className="tix-head">
              <span id="tix-h">
                {onTeam ? 'Your project' : myApp ? 'Your application' : 'Open roles'}
              </span>
              <span>{onTeam ? '' : myApp ? myApp.role.title : `${count(spots, 'spot')} open`}</span>
            </div>
            <div className="tix-body">
              {onTeam ? (
                <MyApplication status="accepted" projectId={onTeam.id} />
              ) : myApp ? (
                <MyApplication status={myApp.status} projectId={myApp.project.id} />
              ) : open.length === 0 ? (
                <p className="tix-lead">Every role is filled.</p>
              ) : (
                <>
                  <p className="tix-lead">Pick the role you’d like to apply for:</p>
                  <div className="tix-list" role="radiogroup" aria-labelledby="tix-h">
                    {open.map((r) => (
                      <div
                        key={r.id}
                        className="opt"
                        role="radio"
                        tabIndex={r.id === role?.id ? 0 : -1}
                        aria-checked={r.id === role?.id}
                        onClick={() => setSelected(r.id)}
                        onKeyDown={(e) => {
                          if (e.key === ' ' || e.key === 'Enter') {
                            e.preventDefault();
                            setSelected(r.id);
                          }
                        }}
                      >
                        <span className="opt-check">
                          <Icon name="check" />
                        </span>
                        <span>
                          <span className="opt-name">{r.title}</span>
                          <span className="opt-meta">
                            <span className="chip">
                              {r.slotsLeft} of {r.slots} open
                            </span>
                            <span className="chip">
                              {r.inPerson
                                ? `In person${r.location ? `, ${r.location.split(',')[0]}` : ''}`
                                : 'Remote'}
                            </span>
                            {adultsOnly(r) && <span className="chip">18+</span>}
                            {r.videoRequired && <span className="chip">Video answer</span>}
                          </span>
                        </span>
                        <span className="opt-pay">{payText(r.pay)}</span>
                        <span className="opt-more">
                          {r.description && <span>{r.description}</span>}
                          {r.questions.length > 0 && (
                            <span>
                              <b>You’ll answer</b>
                              <ol>
                                {r.questions.map((q) => (
                                  <li key={q}>{q}</li>
                                ))}
                              </ol>
                            </span>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                  <button
                    className="btn accent block"
                    type="button"
                    onClick={() => {
                      const back = `/p/${token}?apply=${role?.id ?? ''}`;
                      if (!who) return void navigate(signInPath(back));
                      // Someone new finishes onboarding first, so owners see a real name and face.
                      if (me.data && !me.data.handle) {
                        return void navigate(`/welcome?next=${encodeURIComponent(back)}`);
                      }
                      setApplying(true);
                    }}
                  >
                    Apply for this role
                  </button>
                  <p className="tix-foot">The organizers pick the team and answer within a week.</p>
                </>
              )}
            </div>
          </section>
        </aside>
      </div>
      <footer className="pg-foot">
        <span>Troupe</span>
      </footer>
      {applying && role && !onTeam && (
        <ApplySheet
          token={token}
          page={page}
          role={role}
          close={() => {
            setApplying(false);
            if (search.has('apply')) setSearch({}, { replace: true });
          }}
        />
      )}
    </article>
  );
}

const STATUS: Readonly<Record<string, string>> = {
  open: 'Sent. The organizers pick the team and answer within a week.',
  accepted: 'You’re on the team.',
  declined: 'They picked other people this time.',
};

function MyApplication(props: { readonly status: string; readonly projectId: string }) {
  return (
    <>
      <p className="tix-lead">{STATUS[props.status] ?? props.status}</p>
      {props.status === 'accepted' && (
        <Link className="btn accent block" to={`/projects/${props.projectId}`}>
          Open the project
        </Link>
      )}
    </>
  );
}

function ApplySheet(props: {
  readonly token: string;
  readonly page: PublicPage;
  readonly role: PageRole;
  readonly close: () => void;
}) {
  const { role, page, token } = props;
  const { who } = useSession();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const dialog = useRef<HTMLDialogElement>(null);
  const [video, setVideo] = useState('');
  const [answers, setAnswers] = useState<string[]>(role.questions.map(() => ''));
  const [samples, setSamples] = useState<string[]>([]);
  const [sample, setSample] = useState('');
  const [adult, setAdult] = useState(false);
  const [problem, setProblem] = useState('');
  const adults = adultsOnly(role);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const send = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/pages/{token}/applications', {
          params: { path: { token } },
          body: {
            roleId: role.id,
            videoUrl: video.trim() || null,
            answers: answers.map((a) => a.trim()),
            sampleLinks: samples,
            ...(adults ? { adultConfirmed: adult } : {}),
            ref: search.get('ref'),
          },
        }),
      ),
    [['my-applications']],
  );

  const submit = () => {
    if (role.videoRequired && !/^https:\/\/\S+\.\S+/.test(video.trim())) {
      return setProblem('Add the link to your video. It starts with https://');
    }
    if (answers.some((a) => !a.trim())) return setProblem('Answer each question.');
    if (adults && !adult) return setProblem('This role is for people 18 or older.');
    if (!who) {
      void navigate(signInPath(`/p/${token}?apply=${role.id}`));
      return;
    }
    setProblem('');
    send.mutate(undefined, { onSuccess: props.close });
  };

  return (
    <dialog className="sheet" ref={dialog} aria-labelledby="apply-h" onClose={props.close}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="sheet-h">
          <div className="grow">
            <h2 id="apply-h">{role.title}</h2>
            <p>
              {page.title}
              {page.owners[0] ? `, pitched by ${page.owners[0].displayName}` : ''}
            </p>
          </div>
          <b className="sheet-pay">{payText(role.pay)}</b>
          <button
            type="button"
            className="ibtn"
            aria-label="Close"
            onClick={() => dialog.current?.close()}
          >
            <Icon name="x" />
          </button>
        </div>
        {role.videoRequired && (
          <div className="field">
            <label htmlFor="a-video">Your video: why you’re in, and what you’d do</label>
            <input
              className="inp"
              id="a-video"
              type="url"
              inputMode="url"
              placeholder="A TikTok, Instagram or YouTube link"
              autoComplete="off"
              value={video}
              onChange={(e) => setVideo(e.target.value)}
            />
          </div>
        )}
        {role.questions.map((q, i) => (
          <div className="field" key={i}>
            <label htmlFor={`a-q${i}`}>
              {q}
              <span className="count">{answers[i]?.length ?? 0} / 2,000</span>
            </label>
            <textarea
              className="inp"
              id={`a-q${i}`}
              maxLength={2000}
              rows={3}
              value={answers[i] ?? ''}
              onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))}
            />
          </div>
        ))}
        <div className="field">
          <span className="lbl">
            <label htmlFor="a-sample">Samples of your work</label>
            <span className="count">Optional, up to 5</span>
          </span>
          <div className="q">
            <input
              className="inp"
              id="a-sample"
              type="url"
              inputMode="url"
              placeholder="https:// a link to something you made"
              autoComplete="off"
              value={sample}
              onChange={(e) => setSample(e.target.value)}
            />
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                if (/^https:\/\/\S+\.\S+/.test(sample.trim()) && samples.length < 5) {
                  setSamples([...samples, sample.trim()]);
                  setSample('');
                }
              }}
            >
              Add
            </button>
          </div>
          <div className="summary">
            {samples.map((s) => (
              <span className="chip" key={s}>
                {s.replace(/^https:\/\/(www\.)?/, '').slice(0, 36)}
              </span>
            ))}
          </div>
        </div>
        {adults && (
          <label className="check">
            <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} />
            I’m 18 or older
          </label>
        )}
        {(problem || send.isError) && (
          <p className="help ws-err">{problem || sayError(send.error)}</p>
        )}
        <button className="btn accent block" type="submit" disabled={send.isPending}>
          Send application
        </button>
        <p className="small muted">
          Only the organizers see what you send.{who ? '' : ' You’ll sign in to send it.'}
        </p>
      </form>
    </dialog>
  );
}
