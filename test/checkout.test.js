import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { startCheckout } from '../src/stripe.js';

function fixture(t) {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const account = store.createAccount('buyer', 'Maya');
  return { store, account };
}

test('an unknown checkout creation outcome is retried against the same purchase', async t => {
  const { store, account } = fixture(t);
  const ids = [];
  const stripe = {
    async create(purchase) {
      ids.push(purchase.id);
      if (ids.length === 1) throw Error('timeout after submitting');
      return { id: 'cs_test_one', url: 'https://checkout.stripe.com/example' };
    },
    async retrieve() {
      return { checkoutStatus: 'open', url: 'https://checkout.stripe.com/example' };
    }
  };
  await assert.rejects(startCheckout(store, stripe, account.id), /timeout/);
  assert.equal(await startCheckout(store, stripe, account.id), 'https://checkout.stripe.com/example');
  assert.equal(await startCheckout(store, stripe, account.id), 'https://checkout.stripe.com/example');
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
  assert.equal(store.purchases(account.id).length, 1);
});

test('checkout stops as soon as the account has access, even with a stale open-session response', async t => {
  const { store, account } = fixture(t);
  const purchase = store.createPurchase(account.id, 2500, 'usd');
  store.bindSession(purchase.id, 'cs_test_previous');
  store.grant(purchase.id, new Date().toISOString());
  const stripe = { retrieve: async () => ({ checkoutStatus: 'open', url: 'https://checkout.stripe.com/example' }) };
  assert.equal(await startCheckout(store, stripe, account.id), null);
});

test('a paid checkout is never replaced, whereas a verified expired checkout can be replaced', async t => {
  const { store, account } = fixture(t);
  const purchase = store.createPurchase(account.id, 2500, 'usd');
  store.bindSession(purchase.id, 'cs_test_previous');
  let observed = { checkoutStatus: 'complete', state: 'paid' };
  const stripe = { retrieve: async () => observed,
    create: async () => ({ id: 'cs_test_new', url: 'https://checkout.stripe.com/new' }) };
  assert.equal(await startCheckout(store, stripe, account.id), null);
  assert.equal(store.purchases(account.id).length, 1);
  observed = { checkoutStatus: 'expired', state: 'expired' };
  assert.equal(await startCheckout(store, stripe, account.id), 'https://checkout.stripe.com/new');
  assert.equal(store.purchases(account.id).length, 2);
});
