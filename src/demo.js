import { randomUUID } from 'node:crypto';

export function newDemo(store) {
  return store.transaction(() => {
    const account = store.createAccount(randomUUID(), 'Maya');
    for (const matched of [true, false]) {
      const purchase = store.createPurchase(account.id, 2500, 'usd');
      const id = 'demo_' + randomUUID();
      store.bindSession(purchase.id, id);
      store.saveFixture({
        id, reference: matched ? purchase.id : null, amount: 2500, currency: 'usd',
        state: 'paid', mode: 'payment', livemode: false
      });
    }
    return account;
  });
}
