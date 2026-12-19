const thankYou = { status: 'resolved', reason: 'Access was already granted for this purchase.' };

function evaluate(purchase, payment) {
  if (!purchase.session_id) return { status: 'pending', reason: 'Checkout is being prepared.' };
  if (!payment || payment.id !== purchase.session_id || payment.reference !== purchase.id) {
    return { status: 'review', reason: 'Checkout could not be matched to the original purchase.' };
  }
  if (payment.livemode !== false || payment.mode !== 'payment') {
    return { status: 'review', reason: 'Expected a one-time test payment.' };
  }
  if (payment.amount !== purchase.amount || payment.currency !== purchase.currency) {
    return { status: 'review', reason: 'The amount or currency differs from the purchase.' };
  }
  if (payment.state === 'pending') {
    return { status: 'pending', reason: 'Stripe has not confirmed payment yet.' };
  }
  if (payment.state !== 'paid') {
    return { status: 'review', reason: 'Payment is no longer eligible or needs investigation.' };
  }
  return { status: 'repairable', reason: 'Paid, but Pro access is missing.' };
}

export function createRecovery(store, provider) {
  async function inspect(id) {
    const purchase = store.purchase(id);
    if (!purchase) return { status: 'missing' };
    const account = store.account(purchase.account_id);
    // A healthy historical purchase needs no provider lookup during reconciliation.
    if (store.hasGrant(id)) return { purchase, account, ...thankYou };
    const payment = purchase.session_id ? await provider.retrieve(purchase.session_id) : null;
    return { purchase, account, payment, ...evaluate(purchase, payment) };
  }

  async function fulfill(id, actor, eventId) {
    if (eventId && store.seen(eventId)) return { status: 'duplicate' };
    const observed = await inspect(id);
    if (!observed.purchase) return observed;

    // Keep the remote call above outside the transaction. Take the write lock
    // before checking the current local state and committing grant + audit.
    return store.transaction(() => {
      if (eventId && store.seen(eventId)) return { status: 'duplicate' };
      const purchase = store.purchase(id);
      const at = new Date().toISOString();
      let result = store.hasGrant(id) ? thankYou : evaluate(purchase, observed.payment);
      if (result.status === 'repairable' && store.grant(id, at)) {
        result = { status: 'granted', reason: 'Pro access granted to the purchase account.' };
      }
      store.record(id, actor, result.status, result.reason, at);
      // Keep pending delivery retryable. A settled event can also arrive independently.
      if (eventId && result.status !== 'pending') store.recordEvent(eventId, id);
      return result;
    });
  }

  return {
    preview: inspect,
    async scan(accountId) {
      const results = [];
      for (const purchase of store.purchases(accountId)) {
        try {
          results.push(await inspect(purchase.id));
        } catch {
          results.push({
            purchase, account: store.account(purchase.account_id), status: 'unavailable',
            reason: 'Payment provider could not be reached. Try checking again.'
          });
        }
      }
      const order = ['repairable', 'review', 'unavailable', 'pending', 'resolved'];
      return results.sort((left, right) => order.indexOf(left.status) - order.indexOf(right.status));
    },
    apply: (id, actor) => fulfill(id, actor),
    async webhook(eventId, sessionId, reference) {
      if (store.seen(eventId)) return { status: 'duplicate' };
      const purchase = store.forSession(sessionId);
      if (purchase) return fulfill(purchase.id, 'Stripe webhook', eventId);
      if (reference && store.purchase(reference)?.session_id === null) {
        // Stripe may deliver before the Checkout creation response has been persisted.
        throw new Error('Checkout link is not saved yet; retry delivery');
      }
      return { status: 'unmatched' };
    }
  };
}
