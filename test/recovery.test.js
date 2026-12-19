import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/store.js';
import { createRecovery } from '../src/recovery.js';

function setup(t, retrieve) {
  const dir = mkdtempSync(join(tmpdir(), 'checkout-recovery-'));
  const path = join(dir, 'test.sqlite');
  const store = openStore(path);
  const second = openStore(path);
  t.after(() => { second.close(); store.close(); rmSync(dir, { recursive: true }); });
  const account = store.createAccount('maya', 'Maya');
  const purchase = store.createPurchase(account.id, 2500, 'usd');
  store.bindSession(purchase.id, 'cs_maya');
  const payment = {
    id: 'cs_maya', reference: purchase.id, amount: 2500, currency: 'usd',
    state: 'paid', mode: 'payment', livemode: false
  };
  const provider = { retrieve: retrieve ?? (async () => ({ ...payment })) };
  return { path, store, second, purchase, payment, account,
    recovery: createRecovery(store, provider), other: createRecovery(second, provider) };
}

test('paid and locked purchase is discoverable without a webhook; preview leaves it locked', async t => {
  const { recovery, account, purchase, store } = setup(t);
  store.createAccount('maya', 'Maya');
  assert.equal(store.hasAccess(account.id), false);
  assert.deepEqual((await recovery.scan(account.id)).map(item => item.status), ['repairable']);
  assert.deepEqual((await recovery.scan(account.id)).map(item => item.purchase.id), [purchase.id]);
  assert.equal((await recovery.preview(purchase.id)).status, 'repairable');
  assert.equal(store.hasAccess(account.id), false);
  assert.equal((await recovery.apply(purchase.id, 'Support')).status, 'granted');
  assert.equal(store.hasAccess(account.id), true);
  assert.equal((await recovery.apply(purchase.id, 'Support')).status, 'resolved');
  assert.equal(store.audit(purchase.id).filter(entry => entry.outcome === 'granted').length, 1);
});

test('pending and delayed events are checked against current provider state', async t => {
  const { recovery, purchase, payment, store, account } = setup(t);
  payment.state = 'pending';
  assert.equal((await recovery.webhook('evt_pending', payment.id)).status, 'pending');
  assert.equal(store.hasAccess(account.id), false);
  payment.state = 'paid';
  assert.equal((await recovery.webhook('evt_settled', payment.id)).status, 'granted');
  assert.equal((await recovery.webhook('evt_settled', payment.id)).status, 'duplicate');
  assert.equal((await recovery.webhook('evt_late', payment.id)).status, 'resolved');
  assert.equal(store.audit(purchase.id).filter(entry => entry.outcome === 'granted').length, 1);
});

test('overlapping repair and webhook operations use one grant across database connections', async t => {
  let arrive = 0;
  let release;
  const both = new Promise(resolve => { release = resolve; });
  const { recovery, other, purchase, payment, store } = setup(t, async () => {
    if (++arrive === 2) release();
    await both;
    return { ...payment };
  });
  const results = await Promise.all([
    recovery.apply(purchase.id, 'Support'),
    other.webhook('evt_race', payment.id)
  ]);
  assert.deepEqual(results.map(item => item.status).sort(), ['granted', 'resolved']);
  assert.equal(store.audit(purchase.id).filter(entry => entry.outcome === 'granted').length, 1);
});

test('two operators confirming the same preview have one winner', async t => {
  const { recovery, other, purchase, payment, store } = setup(t);
  assert.equal((await recovery.preview(purchase.id)).status, 'repairable');
  const results = await Promise.all([
    recovery.apply(purchase.id, 'First operator'),
    other.apply(purchase.id, 'Second operator')
  ]);
  assert.deepEqual(results.map(item => item.status).sort(), ['granted', 'resolved']);
  assert.equal(store.audit(purchase.id).filter(entry => entry.outcome === 'granted').length, 1);
  assert.equal((await other.webhook('evt_after', payment.id)).status, 'resolved');
});

test('an ineligible or uncertain payment cannot be granted even after a valid preview', async t => {
  const { recovery, purchase, payment, account, store } = setup(t);
  assert.equal((await recovery.preview(purchase.id)).status, 'repairable');
  for (const [key, mismatch] of Object.entries({
    reference: null, amount: 1, currency: 'eur', livemode: true, mode: 'subscription', id: 'wrong',
    state: 'blocked'
  })) {
    const original = payment[key];
    payment[key] = mismatch;
    assert.equal((await recovery.apply(purchase.id, 'Support')).status, 'review', key);
    payment[key] = original;
  }
  assert.equal(store.hasAccess(account.id), false);
  assert.equal(store.audit(purchase.id).length, 7);
});

test('a temporary provider failure makes the webhook retryable', async t => {
  let fail = true;
  const { payment, recovery } = setup(t, async () => {
    if (fail) throw Error('network');
    return payment;
  });
  await assert.rejects(recovery.webhook('evt_retry', payment.id), /network/);
  fail = false;
  assert.equal((await recovery.webhook('evt_retry', payment.id)).status, 'granted');
});

test('a failed audit write rolls back the grant and leaves the same event retryable', async t => {
  const { path, recovery, payment, account, store, purchase } = setup(t);
  const connection = new DatabaseSync(path);
  t.after(() => connection.close());
  connection.exec(`
    CREATE TRIGGER reject_audit BEFORE INSERT ON audit
    BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END
  `);
  await assert.rejects(recovery.webhook('evt_rollback', payment.id), /audit unavailable/);
  assert.equal(store.hasAccess(account.id), false);
  assert.equal(store.seen('evt_rollback'), false);
  connection.exec('DROP TRIGGER reject_audit');
  assert.equal((await recovery.webhook('evt_rollback', payment.id)).status, 'granted');
  assert.equal(store.audit(purchase.id).length, 1);
});
