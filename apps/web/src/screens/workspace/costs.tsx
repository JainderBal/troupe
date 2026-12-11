import type { components } from '@troupe/client';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { unwrap } from '../../api/errors';
import {
  useCosts,
  useMembers,
  useMyContributions,
  usePermissions,
  useTasks,
} from '../../api/project';
import { useApiMutation, useMe } from '../../api/queries';
import { Avatar } from '../../ui/avatar';
import { money } from '../../ui/format';
import { sayError } from '../../ui/say';
import { useWorkspace } from './frame';

type Cost = components['schemas']['Cost'];

const STATUS: Readonly<Record<Cost['status'], string>> = {
  open: 'Waiting for approvals',
  approved: 'Approved, chip in',
  funding: 'Chipping in',
  funded: 'Funded',
  released: 'Sent to the buyer',
  completed: 'Receipt posted',
  declined: 'Declined',
  cancelled: 'Cancelled',
  refunding: 'Refunding',
  refunded: 'Refunded',
};

/** Shared costs: everyone approves each one by hand, chips in their part, and the buyer posts a receipt. */
export function CostsView() {
  const { project } = useWorkspace();
  const costs = useCosts(project.id);
  const permissions = usePermissions(project.id);
  const [search] = useSearchParams();
  const [proposing, setProposing] = useState(false);
  const can = (a: string) =>
    [...(permissions.data?.actions ?? []), ...(permissions.data?.ownActions ?? [])].some(
      (x) => x === a,
    );
  const items = costs.data?.items ?? [];
  return (
    <div className="view on" data-view="costs">
      <header className="vhead">
        <div className="grow">
          <h1>Costs</h1>
        </div>
        {can('cost.propose') && (
          <button className="btn line sm" type="button" onClick={() => setProposing(!proposing)}>
            Propose a cost
          </button>
        )}
      </header>
      <div className="feed">
        <div className="sp-wrap cs-wrap">
          {search.get('paid') && (
            <div className="sp-mine">
              <b>Thanks for chipping in</b>
              <p>Your part shows as paid once Stripe confirms it, usually within a minute.</p>
            </div>
          )}
          {proposing && <ProposeCost projectId={project.id} done={() => setProposing(false)} />}
          {items.length === 0 && !proposing && (
            <div className="empty">
              <b>No costs yet</b>
              <span>
                When something needs buying, like a music licence, someone proposes it here (or
                their Claude Code does), and everyone approves it by hand.
              </span>
            </div>
          )}
          {items.map((c) => (
            <CostCard key={c.id} projectId={project.id} cost={c} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** The costs proposed on one task, in its thread, so people approve and chip in where they talk. */
export function TaskCosts(props: { readonly projectId: string; readonly taskId: string }) {
  const costs = useCosts(props.projectId);
  const mine = (costs.data?.items ?? []).filter((c) => c.taskId === props.taskId);
  if (mine.length === 0) return null;
  return (
    <div className="ws-taskcosts">
      {mine.map((c) => (
        <CostCard key={c.id} projectId={props.projectId} cost={c} />
      ))}
    </div>
  );
}

function CostCard(props: { readonly projectId: string; readonly cost: Cost }) {
  const { cost: c, projectId } = props;
  const me = useMe();
  const members = useMembers(projectId);
  const mine = useMyContributions();
  const name = (id: string) =>
    members.data?.items.find((m) => m.userId === id)?.displayName ?? 'Someone';
  const myPart = mine.data?.items.find((x) => x.costId === c.id);
  const [spent, setSpent] = useState(String(c.totalCents / 100));
  const refresh = [['project', projectId], ['contributions']] as const;
  const approve = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/costs/{costId}/approve', {
          params: { path: { projectId, costId: c.id } },
          body: { version: c.version },
        }),
      ),
    refresh,
  );
  const chipIn = useApiMutation((client, contributionId: string) =>
    unwrap(
      client.POST('/api/v1/me/contributions/{contributionId}/checkout', {
        params: { path: { contributionId } },
      }),
    ),
  );
  const receipt = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/costs/{costId}/receipt', {
          params: { path: { projectId, costId: c.id } },
          body: { spentCents: Math.round(Number(spent) * 100) },
        }),
      ),
    refresh,
  );
  const failed = approve.error ?? chipIn.error ?? receipt.error;
  const awaitingMe = !!me.data && c.status === 'open' && c.awaiting.includes(me.data.id);

  return (
    <section className="sp ws-cost">
      <div className="sp-fee">
        <span>
          <b>{c.purpose}</b>
          <br />
          <small className="muted">
            {STATUS[c.status]}, bought by {name(c.buyerId)}
          </small>
        </span>
        <b>{money(c.totalCents, c.currency)}</b>
      </div>
      {c.shares.map((s) => (
        <div className="sp-row" key={s.userId}>
          <Avatar id={s.userId} />
          <span className="sp-who">
            <b>{name(s.userId)}</b>
            <small>
              {c.approvals.some((a) => a.userId === s.userId) ? 'Approved' : 'Hasn’t approved yet'}
            </small>
          </span>
          <span className="sp-r">
            <b>{money(s.amountCents, c.currency)}</b>
          </span>
        </div>
      ))}
      <div className="summary">
        {awaitingMe && (
          <button
            className="btn accent sm"
            type="button"
            disabled={approve.isPending}
            onClick={() => approve.mutate(undefined)}
          >
            Approve
          </button>
        )}
        {myPart?.status === 'requested' && ['approved', 'funding'].includes(c.status) && (
          <button
            className="btn accent sm"
            type="button"
            disabled={chipIn.isPending}
            onClick={() =>
              chipIn.mutate(myPart.id, { onSuccess: (r) => window.location.assign(r.url) })
            }
          >
            Chip in {money(myPart.amountCents, myPart.currency)}
          </button>
        )}
        {myPart?.status === 'paid' && <span className="chip">You chipped in</span>}
        {me.data?.id === c.buyerId && c.status === 'released' && c.receiptRequired && (
          <>
            <input
              className="inp ws-spent"
              type="number"
              min={0}
              step={0.01}
              aria-label="What you spent"
              value={spent}
              onChange={(e) => setSpent(e.target.value)}
            />
            <button
              className="btn line sm"
              type="button"
              disabled={receipt.isPending}
              onClick={() => receipt.mutate(undefined)}
            >
              Post the receipt
            </button>
          </>
        )}
      </div>
      {failed && <p className="help ws-err">{sayError(failed)}</p>}
    </section>
  );
}

function ProposeCost(props: { readonly projectId: string; readonly done: () => void }) {
  const members = useMembers(props.projectId);
  const tasks = useTasks(props.projectId);
  const me = useMe();
  const [taskId, setTaskId] = useState('');
  const [purpose, setPurpose] = useState('');
  const [total, setTotal] = useState('');
  const people = members.data?.items.filter((m) => m.role !== 'joining') ?? [];
  const myTasks =
    tasks.data?.items.filter((t) => t.createdBy === me.data?.id && t.status !== 'done') ?? [];
  const chosenTask = taskId || myTasks[0]?.id || '';
  const propose = useApiMutation(
    (client) => {
      const cents = Math.round(Number(total) * 100);
      const each = Math.floor(cents / people.length);
      const shares = people.map((m, i) => ({
        userId: m.userId,
        amountCents: i === 0 ? cents - each * (people.length - 1) : each,
      }));
      return unwrap(
        client.POST('/api/v1/projects/{projectId}/costs', {
          params: { path: { projectId: props.projectId } },
          body: {
            taskId: chosenTask,
            purpose: purpose.trim(),
            totalCents: cents,
            deadline: new Date(Date.now() + 7 * 86_400_000).toISOString(),
            buyerId: me.data?.id,
            shares,
          },
        }),
      );
    },
    [['project', props.projectId]],
  );
  return (
    <section className="sp">
      <h2>Propose a cost</h2>
      <div className="field">
        <label htmlFor="c-task">For a task you created</label>
        <select
          className="inp"
          id="c-task"
          value={chosenTask}
          onChange={(e) => setTaskId(e.target.value)}
        >
          {myTasks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.ref} {t.title}
            </option>
          ))}
        </select>
      </div>
      <div className="pair">
        <div className="field">
          <label htmlFor="c-what">What it’s for</label>
          <input
            className="inp"
            id="c-what"
            placeholder="A music licence for the trailer"
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="c-total">Total</label>
          <input
            className="inp"
            id="c-total"
            type="number"
            min={1}
            step={0.01}
            value={total}
            onChange={(e) => setTotal(e.target.value)}
          />
        </div>
      </div>
      <p className="small muted">
        You buy it. It’s split evenly between {people.length} people; each approves and chips in.
      </p>
      {propose.isError && <p className="help ws-err">{sayError(propose.error)}</p>}
      <button
        className="btn accent sm"
        type="button"
        disabled={!purpose.trim() || !(Number(total) > 0) || !chosenTask || propose.isPending}
        onClick={() => propose.mutate(undefined, { onSuccess: props.done })}
      >
        Propose it
      </button>
    </section>
  );
}
