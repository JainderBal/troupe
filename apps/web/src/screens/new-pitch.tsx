import type { components } from '@troupe/client';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { unwrap } from '../api/errors';
import { ifMatch, pagePath, usePitchPage, useRoles } from '../api/project';
import { useApiMutation } from '../api/queries';
import { count } from '../ui/format';
import { Icon } from '../ui/icon';
import { adultsOnly, payText } from '../ui/pay';
import { videoPlatform } from '../ui/prose';
import { sayError } from '../ui/say';
import { TeamInvites } from './workspace/invites';
import { copyText } from '../ui/copy';

type Project = components['schemas']['Project'];
type Role = components['schemas']['Role'];
type PayInput = components['schemas']['NewRole']['pay'];

const STEPS = ['Overview', 'Story', 'Roles', 'Team', 'Open the page'] as const;
const PROMPTS = ['What we’ll make', 'Who we need', 'When it happens', 'How the money works'];
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Pitch a project: what people see first, the story, the roles, then open its page. */
export function NewPitch() {
  const [step, setStep] = useState(0);
  const [project, setProject] = useState<Project | null>(null);
  const [title, setTitle] = useState('');
  const [video, setVideo] = useState('');
  const [timezone, setTimezone] = useState(ZONE);
  const [story, setStory] = useState('');
  const [problem, setProblem] = useState('');

  const save = useApiMutation(
    async (client, _: undefined): Promise<Project> => {
      const fields = {
        title: title.trim(),
        description: story.trim() || null,
        pitchVideoUrl: video.trim() || null,
        timezone,
      };
      if (!project) return unwrap(client.POST('/api/v1/projects', { body: fields }));
      return unwrap(
        client.PATCH('/api/v1/projects/{projectId}', {
          params: { path: { projectId: project.id }, header: ifMatch(project.version) },
          body: fields,
        }),
      );
    },
    [['projects']],
  );

  const next = () => {
    if (step === 0) {
      if (!title.trim()) return setProblem('Give the project a title.');
      if (video.trim() && !/^https:\/\/\S+\.\S+/.test(video.trim())) {
        return setProblem('The video link starts with https://');
      }
      if (video.trim() && !videoPlatform(video.trim())) {
        return setProblem(
          'That link isn’t a TikTok, Instagram, YouTube or Vimeo video. Copy it from the video’s Share button.',
        );
      }
    }
    setProblem('');
    if (step === 1 || (step === 0 && project)) {
      save.mutate(undefined, {
        onSuccess: (saved) => {
          setProject(saved);
          setStep(step + 1);
        },
      });
      return;
    }
    setStep(step + 1);
  };

  const done = (i: number) =>
    i === 0
      ? !!title.trim()
      : i === 1
        ? !!story.trim() && !!project
        : i === 2 || i === 3
          ? !!project
          : false;

  return (
    <section className="screen on" id="s-new">
      <div className="np-top">
        <Link className="back" to="/">
          <Icon name="arrow-left" />
          Your projects
        </Link>
        {project && (
          <span className="saved">
            <span className="dot" />
            Draft, saved
          </span>
        )}
        <span className="grow" />
      </div>
      <div className="np">
        <h1>Pitch a project</h1>
        <p>Nobody can see the page until you open it. After that, only people with the link can.</p>
        <ol className="steps">
          {STEPS.map((s, i) => (
            <li key={s}>
              <button
                type="button"
                className={done(i) ? 'done' : undefined}
                aria-current={i === step ? 'step' : undefined}
                disabled={i > 1 && !project}
                onClick={() => setStep(i)}
              >
                <span className="sn">{String(i + 1).padStart(2, '0')}</span>
                {s}
              </button>
            </li>
          ))}
        </ol>
        <form noValidate onSubmit={(e) => e.preventDefault()}>
          {step === 0 && (
            <Panel title="Overview" lead="What people see first, above your video.">
              <Field id="f-title" label="Project title" count={title.length} max={120}>
                <input
                  className="inp"
                  id="f-title"
                  maxLength={120}
                  autoComplete="off"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </Field>
              <Field id="f-video" label="Pitch video link">
                <input
                  className="inp"
                  id="f-video"
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  placeholder="A TikTok, Instagram or YouTube link"
                  value={video}
                  onChange={(e) => setVideo(e.target.value)}
                />
                {videoPlatform(video) && (
                  <div className="vid-preview">On {videoPlatform(video)}</div>
                )}
              </Field>
              <Field id="f-tz" label="Time zone">
                <input
                  className="inp"
                  id="f-tz"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                />
              </Field>
            </Panel>
          )}
          {step === 1 && (
            <Panel
              title="Story"
              lead="This is the only text on the page. Share anything private in the group chat once people join."
            >
              <div className="field">
                <div className="lbl">
                  <label htmlFor="f-desc">What anyone with the link reads</label>
                  <span className="count">{story.length.toLocaleString('en-US')} / 5,000</span>
                </div>
                <div className="prompts">
                  {PROMPTS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() =>
                        setStory(`${story.trimEnd()}${story.trim() ? '\n\n' : ''}## ${p}\n`)
                      }
                    >
                      {p}
                    </button>
                  ))}
                </div>
                <div className="editor">
                  <textarea
                    id="f-desc"
                    maxLength={5000}
                    value={story}
                    onChange={(e) => setStory(e.target.value)}
                  />
                </div>
              </div>
            </Panel>
          )}
          {step === 2 && project && <RolesStep projectId={project.id} />}
          {step === 3 && project && (
            <Panel
              title="Team"
              lead="Already know who you want? Invite them by handle, or by email if they aren’t on Troupe yet. Everyone else applies from the page."
            >
              <TeamInvites projectId={project.id} canSend />
            </Panel>
          )}
          {step === 4 && project && <OpenStep project={project} hasStory={!!story.trim()} />}
          {problem && <p className="help ws-err">{problem}</p>}
          {save.isError && <p className="help ws-err">{sayError(save.error)}</p>}
          <div className="np-foot">
            {step > 0 ? (
              <button className="btn ghost" type="button" onClick={() => setStep(step - 1)}>
                Back
              </button>
            ) : (
              <span />
            )}
            {step < STEPS.length - 1 && (
              <button className="btn accent" type="button" disabled={save.isPending} onClick={next}>
                Save and continue
              </button>
            )}
          </div>
        </form>
      </div>
    </section>
  );
}

function Panel(props: {
  readonly title: string;
  readonly lead: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="panel on">
      <h2>{props.title}</h2>
      <p className="lead">{props.lead}</p>
      {props.children}
    </section>
  );
}

function Field(props: {
  readonly id: string;
  readonly label: string;
  readonly count?: number;
  readonly max?: number;
  readonly children: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={props.id}>
        {props.label}
        {props.max !== undefined && (
          <span className="count">
            {props.count ?? 0} / {props.max}
          </span>
        )}
      </label>
      {props.children}
    </div>
  );
}

function RolesStep(props: { readonly projectId: string }) {
  const roles = useRoles(props.projectId);
  const open = roles.data?.items.filter((r) => r.status === 'open') ?? [];
  const [adding, setAdding] = useState(open.length === 0);
  const spots = open.reduce((n, r) => n + r.slots, 0);
  return (
    <Panel
      title="Roles"
      lead="Ask for people by what they’ll do. Every role says what it pays, so nobody applies on a guess."
    >
      <div className="summary">
        <span className="chip">
          {open.length} {open.length === 1 ? 'role' : 'roles'}
        </span>
        <span className="chip">
          {spots} {spots === 1 ? 'spot' : 'spots'}
        </span>
      </div>
      <div className="tix-list">
        {open.map((r) => (
          <RoleRow key={r.id} projectId={props.projectId} role={r} />
        ))}
      </div>
      {adding || open.length === 0 ? (
        <RoleForm projectId={props.projectId} done={() => setAdding(false)} />
      ) : (
        <button className="add" type="button" onClick={() => setAdding(true)}>
          Add a role
        </button>
      )}
    </Panel>
  );
}

function RoleRow(props: { readonly projectId: string; readonly role: Role }) {
  const { role } = props;
  const close = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/roles/{roleId}/close', {
          params: { path: { projectId: props.projectId, roleId: role.id } },
        }),
      ),
    [['project', props.projectId, 'roles']],
  );
  return (
    <div className="rcard">
      <div className="rcard-h">
        <span className="grow">
          <b>{role.title}</b>
          <span className="chips">
            <span className="chip">
              {role.inPerson ? `In person${role.location ? `, ${role.location}` : ''}` : 'Remote'}
            </span>
            {adultsOnly(role) && <span className="chip">18+</span>}
            {role.videoRequired && <span className="chip">Video answer</span>}
            <span className="chip">
              {role.slots} {role.slots === 1 ? 'person' : 'people'}
            </span>
          </span>
        </span>
        <span className="pay">{payText(role.pay)}</span>
        <button
          className="btn xs ghost"
          type="button"
          disabled={close.isPending}
          onClick={() => close.mutate(undefined)}
        >
          Remove
        </button>
      </div>
    </div>
  );
}

function RoleForm(props: { readonly projectId: string; readonly done: () => void }) {
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [slots, setSlots] = useState(1);
  const [kind, setKind] = useState<PayInput['kind']>('share');
  const [amount, setAmount] = useState('10');
  const [currency, setCurrency] = useState('cad');
  const [inPerson, setInPerson] = useState(false);
  const [location, setLocation] = useState('');
  const [adults, setAdults] = useState(false);
  const [videoRequired, setVideoRequired] = useState(true);
  const [questions, setQuestions] = useState<string[]>([]);
  const [problem, setProblem] = useState('');

  const add = useApiMutation(
    (client, pay: PayInput) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/roles', {
          params: { path: { projectId: props.projectId } },
          body: {
            title: title.trim(),
            description: desc.trim() || null,
            pay,
            slots,
            inPerson,
            location: inPerson ? location.trim() || null : null,
            adultsOnly: adults || kind !== 'credit' || inPerson,
            videoRequired,
            questions: questions.map((q) => q.trim()).filter(Boolean),
          },
        }),
      ),
    [['project', props.projectId, 'roles']],
  );

  const submit = () => {
    const value = Number(amount);
    if (!title.trim()) return setProblem('Name the role, like editor or home cook.');
    if (kind !== 'credit' && !(value > 0)) return setProblem('Say what it pays.');
    setProblem('');
    const pay: PayInput =
      kind === 'share'
        ? { kind, bps: Math.round(value * 100) }
        : kind === 'fixed'
          ? { kind, cents: Math.round(value * 100), currency }
          : { kind };
    add.mutate(pay, { onSuccess: props.done });
  };

  const forced = kind !== 'credit' || inPerson;
  const sw = (on: boolean, set: (v: boolean) => void, label: string, disabled = false) => (
    <button
      type="button"
      className="switch"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => set(!on)}
    />
  );

  return (
    <div className="rcard" data-open="">
      <div className="rcard-b ws-role">
        <div className="pair">
          <Field id="r-t" label="Role" count={title.length} max={80}>
            <input
              className="inp"
              id="r-t"
              maxLength={80}
              value={title}
              placeholder="Editor, illustrator, home cook…"
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>
          <div className="field">
            <span className="lbl">People it takes</span>
            <div className="stepper">
              <button
                type="button"
                aria-label="One fewer"
                onClick={() => setSlots(Math.max(1, slots - 1))}
              >
                −
              </button>
              <output>{slots}</output>
              <button type="button" aria-label="One more" onClick={() => setSlots(slots + 1)}>
                +
              </button>
            </div>
          </div>
        </div>
        <Field id="r-d" label="What they’ll do">
          <textarea
            className="inp"
            id="r-d"
            rows={3}
            maxLength={2000}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
          />
        </Field>
        <div className="field">
          <span className="lbl">What it pays</span>
          <div className="seg" role="group" aria-label="What it pays">
            {(
              [
                ['share', 'A share'],
                ['fixed', 'A fixed amount'],
                ['credit', 'Credit only'],
              ] as const
            ).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
                {l}
              </button>
            ))}
          </div>
          {kind === 'share' && (
            <Field id="r-share" label="Share for each person, in %">
              <input
                className="inp"
                id="r-share"
                type="number"
                min={0.01}
                max={100}
                step={0.5}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
          )}
          {kind === 'fixed' && (
            <div className="pair">
              <Field id="r-amt" label="Amount for each person">
                <input
                  className="inp"
                  id="r-amt"
                  type="number"
                  min={1}
                  step={1}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </Field>
              <Field id="r-cur" label="Currency">
                <select
                  className="inp"
                  id="r-cur"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                >
                  {['cad', 'usd', 'eur', 'gbp', 'aud'].map((c) => (
                    <option key={c} value={c}>
                      {c.toUpperCase()}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          {kind === 'credit' && (
            <p className="small muted">Named in the credits on everyone’s profile. No money.</p>
          )}
        </div>
        <div className="row-set">
          <div>
            <span className="grow">
              <b>In person</b>
              <span>{inPerson ? 'They need to be there' : 'Done from anywhere'}</span>
            </span>
            {sw(inPerson, setInPerson, 'In person')}
          </div>
          {inPerson && (
            <div>
              <input
                className="inp"
                value={location}
                placeholder="City"
                aria-label="Where it happens"
                maxLength={120}
                onChange={(e) => setLocation(e.target.value)}
              />
            </div>
          )}
          <div>
            <span className="grow">
              <b>18 and over only</b>
              <span>{forced ? 'Always on for paid and in-person roles' : 'Anyone can apply'}</span>
            </span>
            {sw(forced || adults, setAdults, '18 and over only', forced)}
          </div>
          <div>
            <span className="grow">
              <b>Ask for a video</b>
              <span>Applicants send a video link with their answers</span>
            </span>
            {sw(videoRequired, setVideoRequired, 'Ask for a video')}
          </div>
        </div>
        <div className="field">
          <span className="lbl">
            Questions for applicants <span className="count">{questions.length} / 5</span>
          </span>
          {questions.map((q, i) => (
            <div className="q" key={i}>
              <input
                className="inp"
                value={q}
                maxLength={300}
                aria-label={`Question ${i + 1}`}
                onChange={(e) =>
                  setQuestions(questions.map((x, j) => (j === i ? e.target.value : x)))
                }
              />
              <button
                type="button"
                className="ibtn"
                aria-label={`Remove question ${i + 1}`}
                onClick={() => setQuestions(questions.filter((_, j) => j !== i))}
              >
                <Icon name="x" />
              </button>
            </div>
          ))}
          {questions.length < 5 && (
            <div>
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => setQuestions([...questions, ''])}
              >
                Add a question
              </button>
            </div>
          )}
        </div>
        {(problem || add.isError) && (
          <p className="help ws-err">{problem || sayError(add.error)}</p>
        )}
        <div className="summary">
          <button className="btn accent sm" type="button" disabled={add.isPending} onClick={submit}>
            Add this role
          </button>
        </div>
      </div>
    </div>
  );
}

function OpenStep(props: { readonly project: Project; readonly hasStory: boolean }) {
  const { project } = props;
  const page = usePitchPage(project.id);
  const roles = useRoles(project.id);
  const [copied, setCopied] = useState(false);
  const open = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/page/open', {
          params: { path: { projectId: project.id } },
        }),
      ),
    [['project', project.id]],
  );
  const openRoles = roles.data?.items.filter((r) => r.status === 'open') ?? [];
  const spots = openRoles.reduce((n, r) => n + r.slots, 0);
  const rows: [boolean, string, string][] = [
    [true, 'Title', project.title],
    [
      !!project.pitchVideoUrl,
      'Pitch video',
      project.pitchVideoUrl ? (videoPlatform(project.pitchVideoUrl) ?? 'Link added') : 'Missing',
    ],
    [
      props.hasStory,
      'What anyone with the link reads',
      props.hasStory ? 'Written' : 'Needed to open the page',
    ],
    [
      openRoles.length > 0,
      'Open roles',
      `${count(openRoles.length, 'role')}, ${count(spots, 'spot')}`,
    ],
  ];
  const url = page.data?.status === 'open' ? page.data.url : null;
  return (
    <Panel
      title="Open the page"
      lead="Check what’s done, then open it. Only people with the link can see it."
    >
      <div className="checks">
        {rows.map(([ok, label, note]) => (
          <div key={label}>
            <span className={ok ? 'ok' : 'ws-missing'}>
              <Icon name={ok ? 'circle-check' : 'circle-dashed'} />
            </span>
            {label}
            <span>{note}</span>
          </div>
        ))}
        <div>
          <span className="muted">
            <Icon name="handshake" />
          </span>
          Terms<span>Agreed with your team once it’s picked</span>
        </div>
      </div>
      {!url ? (
        <>
          <button
            className="btn accent"
            type="button"
            disabled={!props.hasStory || open.isPending}
            onClick={() => open.mutate(undefined)}
          >
            Open the page
          </button>
          {!props.hasStory && (
            <p className="help">Write what anyone with the link reads first, in Story.</p>
          )}
          {open.isError && <p className="help ws-err">{sayError(open.error)}</p>}
        </>
      ) : (
        <>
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
          <div className="summary">
            <Link className="btn sm ghost" to={pagePath(url)}>
              See the page
            </Link>
            <Link className="btn sm accent" to={`/projects/${project.id}`}>
              Go to the project
            </Link>
          </div>
        </>
      )}
    </Panel>
  );
}
