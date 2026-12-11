import type { components } from '@troupe/client';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { unwrap } from '../api/errors';
import { publicClient, useMe } from '../api/queries';
import { money, when } from '../ui/format';
import { sayError } from '../ui/say';

type PublicPage = components['schemas']['PublicPage'];

/** What the page takes money for: backing the campaign, and buying what the team sells. Both go to Stripe Checkout. */
export function PageMoney(props: { readonly token: string; readonly page: PublicPage }) {
  const { page, token } = props;
  const [search] = useSearchParams();
  const thanks = search.get('pledged')
    ? 'Thanks for backing. You’re only charged if the goal is met.'
    : search.get('bought')
      ? 'Thanks for your order. Stripe emails your receipt.'
      : null;
  const c = page.campaign;
  const offers = page.offers;
  if (!c && offers.length === 0 && !thanks) return null;
  return (
    <>
      {thanks && (
        <section className="tix ws-thanks">
          <div className="tix-body">
            <b>{thanks}</b>
          </div>
        </section>
      )}
      {c && c.status !== 'draft' && <Back token={token} campaign={c} />}
      {offers.length > 0 && <Buy token={token} offers={offers} />}
    </>
  );
}

function Back(props: {
  readonly token: string;
  readonly campaign: NonNullable<PublicPage['campaign']>;
}) {
  const { campaign: c, token } = props;
  const me = useMe();
  const [search] = useSearchParams();
  const [reward, setReward] = useState<string>('');
  const [amount, setAmount] = useState('');
  const [email, setEmail] = useState('');
  const chosen = c.rewards.find((r) => r.id === reward);
  const pledge = useMutation({
    mutationFn: () =>
      unwrap(
        publicClient.POST('/api/v1/public/pages/{token}/pledges', {
          params: { path: { token } },
          body: {
            email: (email || me.data?.email || '').trim(),
            amountCents: Math.round(
              Number(amount || (chosen ? chosen.minimumCents / 100 : 0)) * 100,
            ),
            rewardId: reward || null,
            ref: search.get('ref'),
          },
        }),
      ),
    onSuccess: (r) => window.location.assign(r.checkoutUrl),
  });
  const pct = Math.min(100, (c.pledgedCents / Math.max(1, c.goalCents)) * 100);
  const live = c.status === 'live';
  return (
    <section className="tix" aria-labelledby="back-h">
      <div className="tix-head">
        <span id="back-h">{c.status === 'funded' ? 'Funded' : 'Back this project'}</span>
        <span>{c.backers} backers</span>
      </div>
      <div className="tix-body">
        <div className="ws-goal">
          <div className="ws-bar">
            <span style={{ width: `${pct}%` }} />
          </div>
          <p className="tix-lead">
            <b>{money(c.pledgedCents, c.currency)}</b> of {money(c.goalCents, c.currency)}
            {live ? `, until ${when(c.deadline)}` : ''}
          </p>
        </div>
        {live && (
          <>
            <div className="tix-list" role="radiogroup" aria-label="Rewards">
              {[
                {
                  id: '',
                  title: 'No reward, just back it',
                  minimumCents: 100,
                  left: null as number | null,
                },
                ...c.rewards,
              ].map((r) => (
                <div
                  key={r.id || 'none'}
                  className="opt"
                  role="radio"
                  tabIndex={0}
                  aria-checked={reward === r.id}
                  aria-disabled={r.left === 0}
                  onClick={() => r.left !== 0 && setReward(r.id)}
                  onKeyDown={(e) => e.key === 'Enter' && r.left !== 0 && setReward(r.id)}
                >
                  <span className="opt-check" />
                  <span>
                    <span className="opt-name">{r.title}</span>
                    {r.left !== null && <span className="opt-meta">{r.left} left</span>}
                  </span>
                  <span className="opt-pay">{money(r.minimumCents, c.currency)}+</span>
                </div>
              ))}
            </div>
            <div className="pair">
              <input
                className="inp"
                type="number"
                min={1}
                placeholder={`Amount, ${c.currency.toUpperCase()}`}
                aria-label="How much"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
              {!me.data?.email && (
                <input
                  className="inp"
                  type="email"
                  placeholder="Your email"
                  aria-label="Your email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              )}
            </div>
            <button
              className="btn accent block"
              type="button"
              disabled={pledge.isPending}
              onClick={() => pledge.mutate()}
            >
              Back it on Stripe
            </button>
            {pledge.isError && <p className="help ws-err">{sayError(pledge.error)}</p>}
            <p className="tix-foot">
              All or nothing: you’re charged only if the goal is met. If the project is cancelled,
              you get your money back, less Stripe’s fee.
            </p>
          </>
        )}
      </div>
    </section>
  );
}

function Buy(props: { readonly token: string; readonly offers: PublicPage['offers'] }) {
  const [search] = useSearchParams();
  const buy = useMutation({
    mutationFn: (offerId: string) =>
      unwrap(
        publicClient.POST('/api/v1/public/pages/{token}/checkout', {
          params: { path: { token: props.token } },
          body: { offerId, quantity: 1, ref: search.get('ref') },
        }),
      ),
    onSuccess: (r) => window.location.assign(r.checkoutUrl),
  });
  return (
    <section className="tix pg-buy" aria-labelledby="buy-h">
      <div className="tix-head">
        <span id="buy-h">From the project</span>
        <span>Paid on Stripe</span>
      </div>
      <div className="tix-body">
        {props.offers.map((o) => (
          <div className="sp-fee" key={o.id}>
            <span>
              <b>{o.title}</b>
              {o.left !== null && <small className="muted"> {o.left} left</small>}
            </span>
            <button
              className="btn line sm"
              type="button"
              disabled={buy.isPending || o.left === 0}
              onClick={() => buy.mutate(o.id)}
            >
              {o.left === 0 ? 'Sold out' : `Buy, ${money(o.priceCents, o.currency)}`}
            </button>
          </div>
        ))}
        {buy.isError && <p className="help ws-err">{sayError(buy.error)}</p>}
        <p className="tix-foot">
          Every sale is split between the team, the way they agreed. If the project is cancelled,
          you get your money back, less Stripe’s fee.
        </p>
      </div>
    </section>
  );
}
