import type { components } from '@troupe/client';
import { useState } from 'react';
import { unwrap } from '../../api/errors';
import {
  useAgreement,
  useMembers,
  usePermissions,
  useProposals,
  useTermsDraft,
} from '../../api/project';
import { useApiMutation, useMe } from '../../api/queries';
import { Avatar } from '../../ui/avatar';
import { longDate, money } from '../../ui/format';
import { sayError } from '../../ui/say';
import { useWorkspace } from './frame';

type SplitLine = components['schemas']['SplitLine'];
type Draft = components['schemas']['TermsDraft'];

const today = () => new Date().toISOString().slice(0, 10);
const inTwoWeeks = () => new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);

function lineText(line: SplitLine, currency: string): string {
  if (line.kind === 'share') return `${(line.bps / 100).toLocaleString('en-US')}%`;
  if (line.kind === 'fixed') return money(line.cents, currency);
  return 'Credit only';
}

/** The split and the rest of the terms: propose them, agree to them, then start the work. */
export function TermsView() {
  const { project } = useWorkspace();
  const me = useMe();
  const permissions = usePermissions(project.id);
  const can = (action: string) => permissions.data?.actions.some((a) => a === action) ?? false;
  const agreement = useAgreement(project.id);
  const proposals = useProposals(project.id);
  const open = proposals.data?.items.find((p) => p.status === 'open');
  const [changing, setChanging] = useState(false);
  const proposing = !open && (changing || !agreement.data) && can('terms.propose');
  const draft = useTermsDraft(project.id, proposing);
  const members = useMembers(project.id);
  const name = (id: string) =>
    members.data?.items.find((m) => m.userId === id)?.displayName ?? 'Someone';
  const refresh = [['project', project.id]] as const;
  const agree = useApiMutation(
    (client, version: number) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/terms/proposals/{version}/accept', {
          params: { path: { projectId: project.id, version } },
        }),
      ),
    refresh,
  );
  const start = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/activate', {
          params: { path: { projectId: project.id } },
        }),
      ),
    [...refresh, ['projects']],
  );

  return (
    <div className="view on" data-view="split">
      <header className="vhead">
        <div className="grow">
          <h1>Terms and money</h1>
        </div>
      </header>
      <div className="feed">
        <div className="sp-wrap">
          {open ? (
            <>
              <div className="sp-agree">
                <span className="sp-avs">
                  {open.split.map((l) => (
                    <span
                      className={`sp-a${open.acceptances.some((a) => a.userId === l.userId) ? ' ok' : ''}`}
                      key={l.userId}
                    >
                      <Avatar id={l.userId} />
                    </span>
                  ))}
                </span>
                <span className="sp-count">
                  {open.acceptances.length} of {open.acceptances.length + open.awaiting.length}{' '}
                  agreed
                </span>
              </div>
              {me.data && open.awaiting.includes(me.data.id) ? (
                <section className="sp-mine">
                  <b>{name(open.proposedBy)} proposed the split. Do you agree?</b>
                  <p>Once everyone agrees, it’s the deal: every payout follows it.</p>
                  <button
                    className="btn accent"
                    type="button"
                    disabled={agree.isPending}
                    onClick={() => agree.mutate(open.version)}
                  >
                    Agree to the split
                  </button>
                  {agree.isError && <p className="help ws-err">{sayError(agree.error)}</p>}
                </section>
              ) : (
                <section className="sp-mine">
                  <b>You agreed to the split</b>
                  <p>Waiting for {open.awaiting.map(name).join(', ')}.</p>
                </section>
              )}
              <Split
                lines={open.split}
                currency={open.currency}
                name={name}
                agreed={(id) => open.acceptances.some((a) => a.userId === id)}
              />
              <Dates release={open.releaseDate} end={open.endDate} />
            </>
          ) : proposing && draft.data ? (
            <Propose
              projectId={project.id}
              draft={draft.data}
              name={name}
              basedOn={agreement.data?.version}
              current={agreement.data ?? undefined}
              onDone={() => setChanging(false)}
            />
          ) : agreement.data ? (
            <>
              <div className="sp-agree">
                <span className="sp-avs">
                  {agreement.data.acceptedBy.map((a) => (
                    <span className="sp-a ok" key={a.userId}>
                      <Avatar id={a.userId} />
                    </span>
                  ))}
                </span>
                <span className="sp-count">Everyone agreed</span>
              </div>
              {project.status === 'forming' && (
                <section className="sp-mine">
                  <b>Ready to start</b>
                  <p>
                    Starting opens the board and tasks. The split above is what everyone signed up
                    for.
                  </p>
                  {can('project.activate') ? (
                    <button
                      className="btn accent"
                      type="button"
                      disabled={start.isPending}
                      onClick={() => start.mutate(undefined)}
                    >
                      Start the work
                    </button>
                  ) : (
                    <p className="muted">An owner starts the work.</p>
                  )}
                  {start.isError && <p className="help ws-err">{sayError(start.error)}</p>}
                </section>
              )}
              <Split lines={agreement.data.split} currency={agreement.data.currency} name={name} />
              <Dates release={agreement.data.releaseDate} end={agreement.data.endDate} />
              {can('terms.propose') && project.status !== 'done' && (
                <div className="sp-acts">
                  <button className="btn ghost sm" type="button" onClick={() => setChanging(true)}>
                    Change the split
                  </button>
                </div>
              )}
            </>
          ) : (
            <p className="muted">The owners propose the split once the team is picked.</p>
          )}
          <section className="sp">
            <h3>Costs</h3>
            <div className="sp-fee">
              <span>What anyone chips in for a cost</span>
              <b>Not paid back</b>
            </div>
            <p className="sp-note">It’s theirs to give, and it never changes their cut.</p>
          </section>
        </div>
      </div>
    </div>
  );
}

function Split(props: {
  readonly lines: readonly SplitLine[];
  readonly currency: string;
  readonly name: (id: string) => string;
  readonly agreed?: (id: string) => boolean;
}) {
  const total = props.lines.reduce((n, l) => n + (l.kind === 'share' ? l.bps : 0), 0);
  return (
    <section className="sp" aria-labelledby="sp-split-h">
      <h2 id="sp-split-h">The split</h2>
      {props.lines.map((l) => (
        <div className="sp-row" key={l.userId}>
          <Avatar id={l.userId} />
          <span className="sp-who">
            <b>{props.name(l.userId)}</b>
            <small>
              {l.kind === 'fixed'
                ? 'Fixed pay, paid first'
                : l.kind === 'share'
                  ? 'A share of what’s left'
                  : 'Credit'}
            </small>
          </span>
          <span className="sp-r">
            <b>{lineText(l, props.currency)}</b>
            {props.agreed && (
              <span className={props.agreed(l.userId) ? 'ok' : 'wait'}>
                {props.agreed(l.userId) ? 'Agreed' : 'Hasn’t agreed yet'}
              </span>
            )}
          </span>
        </div>
      ))}
      <div className="sp-total">
        <span>Shares add up to</span>
        <b>{(total / 100).toLocaleString('en-US')}%</b>
      </div>
    </section>
  );
}

function Dates(props: { readonly release: string | null; readonly end: string | null }) {
  const say = (day: string | null) => (day ? longDate(day, today()) : 'Not set yet');
  return (
    <section className="sp">
      <h2>Dates</h2>
      <div className="sp-fee">
        <span>Everyone releases their part</span>
        <b>{say(props.release)}</b>
      </div>
      <div className="sp-fee">
        <span>The work ends</span>
        <b>{say(props.end)}</b>
      </div>
    </section>
  );
}

function Propose(props: {
  readonly projectId: string;
  readonly draft: Draft;
  readonly name: (id: string) => string;
  readonly basedOn?: number;
  readonly current?: { readonly releaseDate: string | null; readonly endDate: string | null };
  readonly onDone?: () => void;
}) {
  const { draft } = props;
  const [split, setSplit] = useState<SplitLine[]>(draft.split);
  const [release, setRelease] = useState(
    () => props.current?.releaseDate ?? draft.releaseDate ?? inTwoWeeks(),
  );
  const [end, setEnd] = useState(() => props.current?.endDate ?? draft.endDate ?? inTwoWeeks());
  const [currency, setCurrency] = useState<string>(
    draft.currency === 'usd' ? 'cad' : draft.currency,
  );
  const [throughTroupe, setThroughTroupe] = useState(true);
  const sources = [
    ...draft.sources,
    ...(throughTroupe && !draft.sources.some((s) => s.kind === 'through_troupe')
      ? [{ label: 'Backing and sales on Troupe', kind: 'through_troupe' as const }]
      : []),
  ];
  const total = split.reduce((n, l) => n + (l.kind === 'share' ? l.bps : 0), 0);
  const propose = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/terms/proposals', {
          params: { path: { projectId: props.projectId } },
          body: {
            ...draft,
            split,
            currency,
            sources,
            startDate: draft.startDate ?? undefined,
            ...(props.basedOn ? { basedOnVersion: props.basedOn } : {}),
            releaseDate: release || undefined,
            endDate: end || undefined,
          },
        }),
      ),
    [['project', props.projectId]],
  );
  const set = (i: number, line: SplitLine) => setSplit(split.map((l, j) => (j === i ? line : l)));

  return (
    <>
      <section className="sp-mine">
        <b>Propose the split</b>
        <p>Everyone in the project agrees to it before the work starts. Shares add up to 100%.</p>
      </section>
      <section className="sp">
        <h2>The split</h2>
        {split.map((l, i) => (
          <div className="sp-row" key={l.userId}>
            <Avatar id={l.userId} />
            <span className="sp-who">
              <b>{props.name(l.userId)}</b>
            </span>
            <span className="sp-r ws-split">
              <select
                className="inp"
                aria-label={`What ${props.name(l.userId)} gets`}
                value={l.kind}
                onChange={(e) => {
                  const kind = e.target.value;
                  set(
                    i,
                    kind === 'share'
                      ? { userId: l.userId, kind, bps: 0 }
                      : kind === 'fixed'
                        ? { userId: l.userId, kind, cents: 0 }
                        : { userId: l.userId, kind: 'credit' },
                  );
                }}
              >
                <option value="share">A share, %</option>
                <option value="fixed">Fixed, {currency.toUpperCase()}</option>
                <option value="credit">Credit only</option>
              </select>
              {l.kind !== 'credit' && (
                <input
                  className="inp"
                  type="number"
                  min={0}
                  step={l.kind === 'share' ? 0.5 : 1}
                  aria-label={`${props.name(l.userId)}’s amount`}
                  value={l.kind === 'share' ? l.bps / 100 : l.cents / 100}
                  onChange={(e) => {
                    const n = Math.round(Number(e.target.value) * 100);
                    set(i, l.kind === 'share' ? { ...l, bps: n } : { ...l, cents: n });
                  }}
                />
              )}
            </span>
          </div>
        ))}
        <div className="sp-total">
          <span>Shares add up to</span>
          <b className={total === 10000 ? undefined : 'ws-err'}>
            {(total / 100).toLocaleString('en-US')}%
          </b>
        </div>
      </section>
      <section className="sp">
        <h2>Dates</h2>
        <div className="pair">
          <div className="field">
            <label htmlFor="t-release">Everyone releases their part</label>
            <input
              className="inp"
              id="t-release"
              type="date"
              value={release}
              onChange={(e) => setRelease(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="t-end">The work ends</label>
            <input
              className="inp"
              id="t-end"
              type="date"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="t-cur">Currency</label>
          <select
            className="inp"
            id="t-cur"
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
          >
            {['cad', 'usd', 'eur', 'gbp', 'aud'].map((c) => (
              <option key={c} value={c}>
                {c.toUpperCase()}
              </option>
            ))}
          </select>
        </div>
        <h3>Where the money comes from</h3>
        <label className="check">
          <input
            type="checkbox"
            checked={throughTroupe}
            onChange={(e) => setThroughTroupe(e.target.checked)}
          />
          Backing and sales on Troupe, split as agreed
        </label>
        {sources.map((s) => (
          <div className="sp-fee" key={s.label}>
            <span>{s.label}</span>
            <b>
              {s.kind === 'through_troupe'
                ? 'Through Troupe, split as agreed'
                : s.kind === 'kept'
                  ? 'Kept by whoever earns it'
                  : 'Settled up'}
            </b>
          </div>
        ))}
      </section>
      {propose.isError && <p className="help ws-err">{sayError(propose.error)}</p>}
      <button
        className="btn accent"
        type="button"
        disabled={total !== 10000 || propose.isPending}
        onClick={() => propose.mutate(undefined, { onSuccess: () => props.onDone?.() })}
      >
        {props.basedOn ? 'Propose the new split' : 'Propose the split'}
      </button>
      {props.basedOn && (
        <button className="btn ghost" type="button" onClick={() => props.onDone?.()}>
          Keep the current split
        </button>
      )}
    </>
  );
}
