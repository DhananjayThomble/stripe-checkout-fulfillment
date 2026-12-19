import Stripe from 'stripe';

export function createStripeProvider({ key, secret, appUrl }) {
  if (!/^(sk|rk)_test_/.test(key ?? '') || !secret?.startsWith('whsec_')) {
    throw new Error('Stripe test mode requires a test API key and webhook signing secret.');
  }

  const stripe = new Stripe(key, { timeout: 6000, maxNetworkRetries: 1 });
  return {
    stripe,
    verify: (body, signature) => stripe.webhooks.constructEvent(body, signature, secret),
    async create(purchase) {
      return stripe.checkout.sessions.create({
        mode: 'payment',
        client_reference_id: purchase.id,
        line_items: [{
          price_data: {
            currency: purchase.currency,
            unit_amount: purchase.amount,
            product_data: { name: 'One-time Pro access' }
          },
          quantity: 1
        }],
        success_url: appUrl + '/customer?checkout=returned',
        cancel_url: appUrl + '/customer'
      }, { idempotencyKey: 'checkout-' + purchase.id });
    },
    async retrieve(id) {
      let session;
      try {
        session = await stripe.checkout.sessions.retrieve(id, {
          expand: ['payment_intent.latest_charge']
        });
      } catch (error) {
        if (error.code === 'resource_missing') return null;
        throw error;
      }
      const intent = session.payment_intent;
      const charge = intent?.latest_charge;
      let state = 'pending';
      if (session.status === 'expired') state = 'expired';
      if (session.status === 'complete' && ['canceled', 'requires_payment_method'].includes(intent?.status)) {
        state = 'blocked';
      }
      if (session.payment_status === 'paid') {
        state = intent?.status === 'succeeded' && charge && charge.amount_refunded === 0
          && charge.disputed === false ? 'paid' : 'blocked';
      }
      return {
        id: session.id, reference: session.client_reference_id, amount: session.amount_total,
        currency: session.currency, mode: session.mode, livemode: session.livemode, state,
        checkoutStatus: session.status, url: session.url
      };
    }
  };
}

const maxRetryAge = 23 * 60 * 60 * 1000;

export async function startCheckout(store, provider, accountId) {
  if (store.hasAccess(accountId)) return null;
  const previous = store.purchases(accountId)[0];
  let observed;
  if (previous?.session_id) {
    observed = await provider.retrieve(previous.session_id);
    if (store.hasAccess(accountId)) return null;
    if (observed?.checkoutStatus === 'open' && observed.url) return observed.url;
    if (observed?.state !== 'expired') return null;
  }

  const purchase = store.transaction(() => {
    if (store.hasAccess(accountId)) return null;
    const latest = store.purchases(accountId)[0];
    if (latest && !latest.session_id) return latest;
    if (latest?.id !== previous?.id) return null;
    return store.createPurchase(accountId, 2500, 'usd');
  });
  if (!purchase || Date.now() - purchase.created_at >= maxRetryAge) return null;

  // If creation times out, the next request reuses both the local row and
  // Stripe idempotency key. The age limit avoids retrying an ambiguous old request.
  const session = await provider.create(purchase);
  store.bindSession(purchase.id, session.id);
  return session.url;
}
