import { unwrap } from '../api/errors';
import { useApiMutation, useApiQuery } from '../api/queries';
import { money, when } from '../ui/format';
import { sayError } from '../ui/say';

/** Your own Stripe account: set it up, finish Stripe's form, see your balance and your bank payouts. */
export function Payouts() {
  const account = useApiQuery(['payout-account'], async (client) => {
    const call = client.GET('/api/v1/me/payout-account');
    if ((await call).response.status === 404) return null;
    return unwrap(call);
  });
  const ready = account.data?.status === 'enabled';
  const balance = useApiQuery(['payout-balance', !!account.data], (client) =>
    account.data ? unwrap(client.GET('/api/v1/me/payout-account/balance')) : Promise.resolve(null),
  );
  const go = (url: string) => window.location.assign(url);
  const create = useApiMutation(
    async (client) => {
      await unwrap(client.POST('/api/v1/me/payout-account', { body: { country: 'CA' } }));
      return unwrap(client.POST('/api/v1/me/payout-account/onboarding-link'));
    },
    [['payout-account']],
  );
  const finish = useApiMutation((client) =>
    unwrap(client.POST('/api/v1/me/payout-account/onboarding-link')),
  );
  const dashboard = useApiMutation((client) =>
    unwrap(client.POST('/api/v1/me/payout-account/dashboard-link')),
  );
  const refresh = useApiMutation(
    (client) => unwrap(client.POST('/api/v1/me/payout-account/refresh')),
    [['payout-account'], ['payout-balance']],
  );
  const failed = create.error ?? finish.error ?? dashboard.error ?? refresh.error;

  return (
    <section className="set-sec" aria-labelledby="set-payouts-h">
      <h2 id="set-payouts-h">Payouts</h2>
      {account.isPending ? null : !account.data ? (
        <div className="set-row">
          <span className="set-l">Your Stripe account</span>
          <div className="set-c">
            <p className="set-p">
              Your pay and your share of every project go to a Stripe account in your own name, and
              Stripe sends it to your bank. Payouts are in Canada for now.
            </p>
            <button
              className="btn accent sm"
              type="button"
              disabled={create.isPending}
              onClick={() => create.mutate(undefined, { onSuccess: (link) => go(link.url) })}
            >
              Set up payouts in Canada
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="set-row">
            <span className="set-l">Your Stripe account</span>
            <div className="set-c">
              <div className="conn">
                <span className={ready ? 'dot' : 'dot ws-dot-wait'} />
                <div>
                  {ready ? 'Ready to be paid' : 'Stripe needs a few more details'}
                  <small>
                    {account.data.country}
                    {account.data.requirementsDue.length > 0 &&
                      `, ${account.data.requirementsDue.length} details to add`}
                  </small>
                </div>
              </div>
              <div className="summary">
                {!ready && (
                  <button
                    className="btn accent sm"
                    type="button"
                    disabled={finish.isPending}
                    onClick={() => finish.mutate(undefined, { onSuccess: (link) => go(link.url) })}
                  >
                    Finish on Stripe
                  </button>
                )}
                <button
                  className="btn ghost sm"
                  type="button"
                  disabled={dashboard.isPending}
                  onClick={() =>
                    dashboard.mutate(undefined, {
                      onSuccess: (link) => window.open(link.url, '_blank'),
                    })
                  }
                >
                  Open your Stripe dashboard
                </button>
                <button
                  className="btn ghost sm"
                  type="button"
                  disabled={refresh.isPending}
                  onClick={() => refresh.mutate(undefined)}
                >
                  Check again
                </button>
              </div>
            </div>
          </div>
          {balance.data && (
            <div className="set-row">
              <span className="set-l">Balance</span>
              <div className="set-c">
                {balance.data.available.length === 0 && balance.data.pending.length === 0 && (
                  <p className="set-p">Nothing yet. Your cut lands here when a project pays out.</p>
                )}
                {balance.data.available.map((b) => (
                  <div className="sp-fee" key={`a${b.currency}`}>
                    <span>Available</span>
                    <b>{money(b.amountCents, b.currency)}</b>
                  </div>
                ))}
                {balance.data.pending.map((b) => (
                  <div className="sp-fee" key={`p${b.currency}`}>
                    <span>On its way</span>
                    <b>{money(b.amountCents, b.currency)}</b>
                  </div>
                ))}
                {balance.data.bankPayouts.map((p, i) => (
                  <div className="sp-fee" key={i}>
                    <span>
                      To your bank, {p.status === 'paid' ? 'arrived' : 'arrives'}{' '}
                      {when(p.arrivalDate)}
                    </span>
                    <b>{money(p.amountCents, p.currency)}</b>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
      {failed && <p className="help ws-err">{sayError(failed)}</p>}
      <p className="help set-note">
        Stripe asks for your ID and bank on its own page. Troupe never sees them, and Stripe sends
        your balance to your bank on its own.
      </p>
    </section>
  );
}
