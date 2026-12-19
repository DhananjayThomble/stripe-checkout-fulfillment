import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openStore } from '../src/store.js';
import { createApp } from '../src/app.js';
import { createStripeProvider } from '../src/stripe.js';

async function start(t, options = {}) {
  const store = openStore(':memory:');
  const app = createApp({ store, ...options });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  function browser() {
    let cookie = '';
    let csrf = '';
    return async function request(path, { method = 'GET', form, includeCsrf = true } = {}) {
      const body = form ? new URLSearchParams(form) : undefined;
      if (body && includeCsrf) body.set('csrf', csrf);
      const response = await fetch(url + path, {
        method, body, redirect: 'manual', headers: cookie ? { cookie } : {}
      });
      const received = response.headers.get('set-cookie');
      if (received) cookie = received.split(';')[0];
      const html = await response.text();
      csrf = html.match(/name="csrf" value="([^"]+)"/)?.[1] ?? csrf;
      return { response, html };
    };
  }
  return { browser, url, store };
}

test('the browser demo discovers, repairs, replays and resets only its own data', async t => {
  const { browser } = await start(t);
  const judge = browser();
  const other = browser();
  for (const visitor of [judge, other]) {
    assert.equal((await visitor('/demo/start', { method: 'POST', form: {} })).response.status, 303);
    assert.match((await visitor('/customer')).html, /Pro is locked/);
  }
  const queue = await judge('/support');
  assert.match(queue.html, /Paid, but Pro access is missing/);
  assert.match(queue.html, /Needs review/);
  const id = queue.html.match(/href="\/support\/([\w-]+)">Inspect Maya's purchase/)[1];
  assert.equal((await other('/support/' + id)).response.status, 404);
  assert.match((await judge('/support/' + id)).html, /Grant Pro to Maya/);
  assert.equal((await judge('/support/' + id + '/repair', {
    method: 'POST', form: {}, includeCsrf: false
  })).response.status, 403);
  const fix = await judge('/support/' + id + '/repair', { method: 'POST', form: {} });
  assert.match(fix.html, /Pro access granted/);
  assert.ok(fix.html.includes('action="/support/' + id + '/repair"'));
  assert.match(fix.html, /<button type="submit">Apply repair again<\/button>/);
  const repeat = await judge('/support/' + id + '/repair', { method: 'POST', form: {} });
  assert.match(repeat.html, /role="status"><strong>Already resolved\./);
  assert.match(repeat.html, /<dt>Grant for this purchase<\/dt><dd>1<\/dd>/);
  const replay = await judge('/support/' + id + '/replay', { method: 'POST', form: {} });
  assert.match(replay.html, /Already resolved/);
  assert.match((await judge('/customer/feature')).html, /Your Pro workspace/);
  assert.equal((await other('/customer/feature')).response.status, 403);
  await judge('/demo/start', { method: 'POST', form: {} });
  assert.match((await judge('/customer')).html, /Pro is locked/);
  assert.equal((await judge('/support/' + id)).response.status, 404);
});

test('test-mode webhook rejects bad authentication and accepts an SDK-signed event', async t => {
  const secret = 'whsec_local_fixture_for_tests';
  const provider = createStripeProvider({ key: 'sk_test_fixture', secret });
  provider.retrieve = async id => ({ id, reference: purchase.id, amount: 2500, currency: 'usd',
    state: 'paid', mode: 'payment', livemode: false });
  const { store, url } = await start(t, {
    mode: 'stripe-test', provider, customerPassword: 'customer-passphrase', operatorPassword: 'operator-passphrase'
  });
  const account = store.createAccount('stripe-test-customer', 'Maya');
  const purchase = store.createPurchase(account.id, 2500, 'usd');
  store.bindSession(purchase.id, 'cs_test_fixture');
  const body = JSON.stringify({ id: 'evt_1', object: 'event', livemode: false,
    type: 'checkout.session.completed', data: { object: { id: 'cs_test_fixture',
      object: 'checkout.session', client_reference_id: purchase.id } } });
  const eventSignature = provider.stripe.webhooks.generateTestHeaderString({ payload: body, secret });
  for (const [signature, status] of [['bad', 400], [eventSignature, 200], [eventSignature, 200]]) {
    const response = await fetch(url + '/stripe/webhook', { method: 'POST', body,
      headers: { 'content-type': 'application/json', 'stripe-signature': signature } });
    assert.equal(response.status, status);
    await response.text();
  }
  assert.equal(store.hasAccess(account.id), true);
  assert.equal(store.audit(purchase.id).length, 1);
});

test('browser policy preserves same-origin form posts and permits Stripe Checkout in test mode', async t => {
  const demo = await start(t);
  const demoHome = await fetch(demo.url);
  assert.equal(demoHome.headers.get('referrer-policy'), 'same-origin');
  assert.match(demoHome.headers.get('content-security-policy'), /form-action 'self';/);
  const stripeApp = await start(t, {
    mode: 'stripe-test', provider: {}, customerPassword: 'customer-passphrase', operatorPassword: 'operator-passphrase'
  });
  const testHome = await fetch(stripeApp.url);
  assert.match(testHome.headers.get('content-security-policy'), /form-action 'self' https:\/\/checkout\.stripe\.com;/);
});
