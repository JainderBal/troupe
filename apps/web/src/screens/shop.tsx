import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { unwrap } from '../api/errors';
import { usePublicPage } from '../api/project';
import { publicClient } from '../api/queries';
import { money } from '../ui/format';
import { sayError } from '../ui/say';
import { PageBar } from './public-page';

/** The product page: what the project sells, with a quantity, paid on Stripe Checkout. */
export function ShopScreen() {
  const { token = '' } = useParams();
  const [search] = useSearchParams();
  const ref = search.get('ref');
  const page = usePublicPage(token, ref);
  const offers = page.data?.offers ?? [];
  const [picked, setPicked] = useState<string | null>(search.get('offer'));
  const [qty, setQty] = useState(1);
  const offer = offers.find((o) => o.id === picked) ?? offers.find((o) => o.left !== 0);
  const most = Math.min(10, offer?.left ?? 10);
  const buy = useMutation({
    mutationFn: () =>
      unwrap(
        publicClient.POST('/api/v1/public/pages/{token}/checkout', {
          params: { path: { token } },
          body: { offerId: offer!.id, quantity: Math.min(qty, most), ref },
        }),
      ),
    onSuccess: (r) => window.location.assign(r.checkoutUrl),
  });
  const back = `/p/${token}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`;

  return (
    <section className="screen on" id="s-shop">
      <PageBar />
      <div className="shop">
        <Link className="back" to={back}>
          ← {page.data?.title ?? 'The project'}
        </Link>
        {page.isPending ? (
          <p className="muted">Loading…</p>
        ) : page.isError ? (
          <div className="empty">
            <b>This page isn’t open</b>
            <span>{sayError(page.error, 'Ask whoever sent the link for a new one.')}</span>
          </div>
        ) : offers.length === 0 ? (
          <div className="empty">
            <b>Nothing on sale right now</b>
            <span>When the team puts something on sale, it shows up here.</span>
          </div>
        ) : (
          <>
            <h1>From {page.data.title}</h1>
            <div className="opts" role="radiogroup" aria-label="What to buy">
              {offers.map((o) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={o.id === offer?.id}
                  className="opt"
                  key={o.id}
                  disabled={o.left === 0}
                  onClick={() => {
                    setPicked(o.id);
                    setQty(1);
                  }}
                >
                  <span>
                    <span className="opt-name">{o.title}</span>
                    {o.description && <span className="sh-desc">{o.description}</span>}
                    {o.left !== null && (
                      <small className="muted">
                        {o.left === 0 ? 'Sold out' : `${o.left} left`}
                      </small>
                    )}
                  </span>
                  <span className="opt-pay">{money(o.priceCents, o.currency)}</span>
                </button>
              ))}
            </div>
            {offer && (
              <div className="shop-buy">
                <div className="shop-qty">
                  <span>How many</span>
                  <button
                    className="btn ghost sm"
                    type="button"
                    aria-label="One fewer"
                    disabled={qty <= 1}
                    onClick={() => setQty(qty - 1)}
                  >
                    −
                  </button>
                  <b aria-live="polite">{Math.min(qty, most)}</b>
                  <button
                    className="btn ghost sm"
                    type="button"
                    aria-label="One more"
                    disabled={qty >= most}
                    onClick={() => setQty(qty + 1)}
                  >
                    +
                  </button>
                </div>
                <button
                  className="btn accent block"
                  type="button"
                  disabled={buy.isPending}
                  onClick={() => buy.mutate()}
                >
                  Continue to payment,{' '}
                  {money(offer.priceCents * Math.min(qty, most), offer.currency)}
                </button>
                {buy.isError && <p className="help ws-err">{sayError(buy.error)}</p>}
                <p className="tix-foot">
                  Paid on Stripe. Every sale is split between the team, the way they agreed. If the
                  project is cancelled, you get your money back, less Stripe’s fee.
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
