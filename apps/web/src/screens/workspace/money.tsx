import { useState } from 'react';
import { unwrap } from '../../api/errors';
import {
  ifMatch,
  useAgreement,
  useCampaign,
  useMembers,
  useMoney,
  useOffers,
  usePayouts,
  usePermissions,
} from '../../api/project';
import { useApiMutation, useMe } from '../../api/queries';
import { Avatar } from '../../ui/avatar';
import { money, when } from '../../ui/format';
import { sayError } from '../../ui/say';
import { useWorkspace } from './frame';

/** The project's money: backing, what it sells, what came in, shipping, and the payout everyone approves. */
export function MoneyView() {
  const { project } = useWorkspace();
  const permissions = usePermissions(project.id);
  const agreement = useAgreement(project.id);
  const can = (a: string) => permissions.data?.actions.some((x) => x === a) ?? false;
  const currency = agreement.data?.currency ?? 'cad';
  return (
    <div className="view on" data-view="money">
      <header className="vhead">
        <div className="grow">
          <h1>Money</h1>
        </div>
      </header>
      <div className="feed">
        <div className="sp-wrap">
          <Summary projectId={project.id} />
          <Campaign
            projectId={project.id}
            currency={currency}
            canEdit={can('campaign.edit')}
            canLaunch={can('campaign.launch')}
          />
          <Offers projectId={project.id} currency={currency} canEdit={can('offer.edit')} />
          {project.status === 'active' && can('project.complete') && (
            <Ship projectId={project.id} />
          )}
          <PayoutsSection
            projectId={project.id}
            currency={currency}
            canPropose={can('payout.propose')}
            done={project.status === 'done'}
          />
        </div>
      </div>
    </div>
  );
}

function Summary(props: { readonly projectId: string }) {
  const summary = useMoney(props.projectId);
  const rows = summary.data?.currencies ?? [];
  return (
    <section className="sp">
      <h2>The project’s account</h2>
      {rows.length === 0 && <p className="sp-note">Nothing has come in yet.</p>}
      {rows.map((c) => (
        <div key={c.currency}>
          <div className="sp-fee">
            <span>Came in, after Stripe’s fees</span>
            <b>{money(c.income.total.netCents, c.currency)}</b>
          </div>
          {c.backing && (
            <div className="sp-fee">
              <span>Pledged by {c.backing.backers} backers</span>
              <b>{money(c.backing.pledgedCents, c.currency)}</b>
            </div>
          )}
          <div className="sp-fee">
            <span>Held for the team</span>
            <b>{money(c.held.totalCents, c.currency)}</b>
          </div>
        </div>
      ))}
    </section>
  );
}

const dayAfter = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

function Campaign(props: {
  readonly projectId: string;
  readonly currency: string;
  readonly canEdit: boolean;
  readonly canLaunch: boolean;
}) {
  const campaign = useCampaign(props.projectId);
  const [goal, setGoal] = useState('1500');
  const [deadline, setDeadline] = useState(() => dayAfter(3));
  const [reward, setReward] = useState('Your name in the credits');
  const [minimum, setMinimum] = useState('25');
  const refresh = [['project', props.projectId]] as const;
  const create = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/campaign', {
          params: { path: { projectId: props.projectId } },
          body: {
            goalCents: Math.round(Number(goal) * 100),
            deadline: new Date(`${deadline}T23:59:00`).toISOString(),
            rewards: reward.trim()
              ? [{ title: reward.trim(), minimumCents: Math.round(Number(minimum) * 100) }]
              : [],
          },
        }),
      ),
    refresh,
  );
  const launch = useApiMutation(
    (client, version: number) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/campaign/launch', {
          params: { path: { projectId: props.projectId }, header: ifMatch(version) },
        }),
      ),
    refresh,
  );
  const c = campaign.data;
  const failed = create.error ?? launch.error;
  if (campaign.isPending) return null;
  return (
    <section className="sp">
      <h2>Backing</h2>
      {c ? (
        <>
          <div className="ws-goal">
            <div className="ws-bar">
              <span
                style={{
                  width: `${Math.min(100, (c.pledgedCents / Math.max(1, c.goalCents)) * 100)}%`,
                }}
              />
            </div>
            <div className="sp-fee">
              <span>
                {c.status === 'draft'
                  ? 'Not launched yet'
                  : c.status === 'live'
                    ? `Live until ${when(c.deadline)}`
                    : c.status === 'funded'
                      ? 'Funded'
                      : c.status}
                {`, ${c.backers} backers`}
              </span>
              <b>
                {money(c.pledgedCents, c.currency ?? props.currency)} of{' '}
                {money(c.goalCents, c.currency ?? props.currency)}
              </b>
            </div>
          </div>
          {c.rewards.map((r) => (
            <div className="sp-fee" key={r.id}>
              <span>{r.title}</span>
              <b>{money(r.minimumCents, c.currency ?? props.currency)}+</b>
            </div>
          ))}
          {c.status === 'draft' && props.canLaunch && (
            <button
              className="btn accent sm"
              type="button"
              disabled={launch.isPending}
              onClick={() => launch.mutate(c.version)}
            >
              Launch the campaign
            </button>
          )}
        </>
      ) : props.canEdit ? (
        <>
          <p className="sp-note">
            All or nothing: backers are charged only if the goal is met by the deadline.
          </p>
          <div className="pair">
            <div className="field">
              <label htmlFor="cg-goal">Goal, {props.currency.toUpperCase()}</label>
              <input
                className="inp"
                id="cg-goal"
                type="number"
                min={1}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="cg-end">Ends</label>
              <input
                className="inp"
                id="cg-end"
                type="date"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
              />
            </div>
          </div>
          <div className="pair">
            <div className="field">
              <label htmlFor="cg-reward">A reward</label>
              <input
                className="inp"
                id="cg-reward"
                value={reward}
                onChange={(e) => setReward(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="cg-min">For pledges from</label>
              <input
                className="inp"
                id="cg-min"
                type="number"
                min={1}
                value={minimum}
                onChange={(e) => setMinimum(e.target.value)}
              />
            </div>
          </div>
          <button
            className="btn line sm"
            type="button"
            disabled={create.isPending}
            onClick={() => create.mutate(undefined)}
          >
            Set up backing
          </button>
        </>
      ) : (
        <p className="sp-note">No campaign.</p>
      )}
      {failed && <p className="help ws-err">{sayError(failed)}</p>}
    </section>
  );
}

function Offers(props: {
  readonly projectId: string;
  readonly currency: string;
  readonly canEdit: boolean;
}) {
  const offers = useOffers(props.projectId);
  const [title, setTitle] = useState('');
  const [price, setPrice] = useState('');
  const [limit, setLimit] = useState('');
  const refresh = [['project', props.projectId, 'offers']] as const;
  const add = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/offers', {
          params: { path: { projectId: props.projectId } },
          body: {
            title: title.trim(),
            priceCents: Math.round(Number(price) * 100),
            limit: limit ? Number(limit) : null,
          },
        }),
      ),
    refresh,
  );
  const activate = useApiMutation(
    (client, offer: { id: string; version: number }) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/offers/{offerId}/activate', {
          params: {
            path: { projectId: props.projectId, offerId: offer.id },
            header: ifMatch(offer.version),
          },
        }),
      ),
    refresh,
  );
  const items = offers.data?.items.filter((o) => o.status !== 'archived') ?? [];
  const failed = add.error ?? activate.error;
  return (
    <section className="sp">
      <h2>Sell from the page</h2>
      <p className="sp-note">
        Tickets, products or the finished thing. Every sale is split the way you agreed.
      </p>
      {items.map((o) => (
        <div className="sp-fee" key={o.id}>
          <span>
            {o.title}
            <br />
            <small className="muted">
              {o.status === 'active' ? 'On sale' : 'Not on sale yet'}, {o.sold} sold
              {o.left !== null ? `, ${o.left} left` : ''}
            </small>
          </span>
          <span className="summary">
            <b>{money(o.priceCents, o.currency ?? props.currency)}</b>
            {o.status === 'draft' && props.canEdit && (
              <button
                className="btn accent xs"
                type="button"
                disabled={activate.isPending}
                onClick={() => activate.mutate(o)}
              >
                Put on sale
              </button>
            )}
          </span>
        </div>
      ))}
      {props.canEdit && (
        <div className="ws-newtask ws-offer">
          <input
            className="inp"
            placeholder="Tickets for the rooftop night"
            aria-label="What you sell"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <input
            className="inp"
            type="number"
            min={1}
            placeholder="Price"
            aria-label="Price"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
          <input
            className="inp"
            type="number"
            min={1}
            placeholder="How many"
            aria-label="How many, or empty for no limit"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
          <button
            className="btn line"
            type="button"
            disabled={!title.trim() || !(Number(price) > 0) || add.isPending}
            onClick={() =>
              add.mutate(undefined, {
                onSuccess: () => {
                  setTitle('');
                  setPrice('');
                  setLimit('');
                },
              })
            }
          >
            Add
          </button>
        </div>
      )}
      {failed && <p className="help ws-err">{sayError(failed)}</p>}
    </section>
  );
}

function Ship(props: { readonly projectId: string }) {
  const ship = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/complete', {
          params: { path: { projectId: props.projectId } },
        }),
      ),
    [['project', props.projectId], ['projects']],
  );
  return (
    <section className="sp-mine">
      <b>Shipped it?</b>
      <p>
        Marking the project done adds it to everyone’s credits and lets an owner propose the payout.
      </p>
      <button
        className="btn accent sm"
        type="button"
        disabled={ship.isPending}
        onClick={() => ship.mutate(undefined)}
      >
        Mark the project done
      </button>
      {ship.isError && <p className="help ws-err">{sayError(ship.error)}</p>}
    </section>
  );
}

function PayoutsSection(props: {
  readonly projectId: string;
  readonly currency: string;
  readonly canPropose: boolean;
  readonly done: boolean;
}) {
  const payouts = usePayouts(props.projectId);
  const summary = useMoney(props.projectId);
  const held =
    summary.data?.currencies.find((c) => c.currency === props.currency)?.held.totalCents ?? 0;
  const members = useMembers(props.projectId);
  const me = useMe();
  const name = (id: string) =>
    members.data?.items.find((m) => m.userId === id)?.displayName ?? 'Someone';
  const refresh = [['project', props.projectId]] as const;
  const propose = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/payouts', {
          params: { path: { projectId: props.projectId } },
          body: { currency: props.currency as 'cad' },
        }),
      ),
    refresh,
  );
  const approve = useApiMutation(
    (client, p: { id: string; statementVersion: number }) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/payouts/{payoutId}/approve', {
          params: { path: { projectId: props.projectId, payoutId: p.id } },
          body: { statementVersion: p.statementVersion },
        }),
      ),
    refresh,
  );
  const items = payouts.data?.items ?? [];
  const failed = propose.error ?? approve.error;
  return (
    <section className="sp">
      <h2>Payouts</h2>
      {items.length === 0 && (
        <p className="sp-note">
          {!props.done
            ? 'Once the project ships, an owner proposes a payout, and everyone approves it.'
            : held > 0
              ? `${money(held, props.currency)} is held for the team. An owner proposes the payout, and everyone approves it.`
              : 'Nothing to pay out yet. Money comes in from backing and sales on the page.'}
        </p>
      )}
      {items.map((p) => (
        <div className="ws-cost" key={p.id}>
          <div className="sp-fee">
            <span>
              <b>Payout {p.number}</b>
              <br />
              <small className="muted">
                {p.status === 'proposed'
                  ? `${p.approvals.length} of ${p.approvals.length + p.awaiting.length} approved`
                  : PAYOUT_STATUS[p.status]}
              </small>
            </span>
          </div>
          {p.statement.payees.map((payee) => {
            const transfer = p.transfers.find((t) => t.userId === payee.userId);
            return (
              <div className="sp-row" key={payee.userId}>
                <Avatar id={payee.userId} />
                <span className="sp-who">
                  <b>{name(payee.userId)}</b>
                  <small>
                    {transfer ? TRANSFER_STATUS[transfer.status] : 'To their Stripe account'}
                  </small>
                </span>
                <span className="sp-r">
                  <b>{money(payee.transferCents, p.currency)}</b>
                </span>
              </div>
            );
          })}
          {p.status === 'proposed' && me.data && p.awaiting.includes(me.data.id) && (
            <button
              className="btn accent sm"
              type="button"
              disabled={approve.isPending}
              onClick={() => approve.mutate(p)}
            >
              Approve the payout
            </button>
          )}
        </div>
      ))}
      {props.canPropose &&
        props.done &&
        held > 0 &&
        !items.some(
          (p) => p.status === 'proposed' || p.status === 'approved' || p.status === 'paying',
        ) && (
          <button
            className="btn line sm"
            type="button"
            disabled={propose.isPending}
            onClick={() => propose.mutate(undefined)}
          >
            Propose a payout
          </button>
        )}
      {failed && <p className="help ws-err">{sayError(failed)}</p>}
    </section>
  );
}

const PAYOUT_STATUS: Readonly<Record<string, string>> = {
  approved: 'Everyone approved. Sending it now',
  paying: 'Everyone approved. Sending each cut',
  paid: 'Paid',
  declined: 'Not approved',
};

const TRANSFER_STATUS: Readonly<Record<string, string>> = {
  held: 'Waiting for them to set up payouts in Settings',
  pending: 'On its way to their Stripe account',
  sent: 'In their Stripe account',
  failed: 'Didn’t go through. Troupe tries again',
  reversed: 'Taken back',
  partially_reversed: 'Partly taken back',
};
