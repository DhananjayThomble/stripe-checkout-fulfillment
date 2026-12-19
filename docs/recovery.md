# How Maya’s purchase gets repaired

## Two records tell different stories

A checkout tells us whether the customer paid. A grant tells us whether the app lets the customer use the feature. They can disagree because the payment happens at Stripe and the grant is written in this app. If the app stops in between, the payment can succeed while the feature stays locked.

Before sending Maya to Stripe, the app creates a local purchase tied to her account and records the price in cents. It sends the purchase ID as the Checkout reference and saves the returned Session ID. Support checks those IDs along with the amount and currency. Two people can use the same billing email, so the purchase’s stored account is what determines who gets access.

## Where to read the implementation

1. [Stripe adapter](../src/stripe.js) creates a Checkout Session and reads its current payment state. A timed-out creation retry reuses the same purchase and Stripe idempotency key. An old ambiguous creation stays for investigation.
2. [Recovery service](../src/recovery.js) compares the provider record and access grant. The queue does a fresh scan without waiting for a webhook. Preview reads evidence and proposes a change. Apply checks the provider again.
3. [Database store](../src/store.js) writes the grant and its audit entry in one transaction. The grant table makes the purchase ID its primary key.
4. [HTTP routes](../src/app.js) tie customer access and support actions to a browser session. They verify Stripe’s signature against the raw body before trusting a Stripe event.
5. [Views](../src/views.js) turn the service’s outcomes into wording a first-time support operator can follow.

## What if two people click Apply?

Imagine two operators open the same preview. Both can read that payment cleared. The first writer takes SQLite’s write lock, creates the grant and audit row, and commits. When the other writer enters the transaction, it reads the grant that already exists and returns **Already resolved**. The same sequence protects against a support operator and a webhook racing. The database primary key backs up the transaction rule.

The term *idempotent* means repeating the same operation has the same effect on the result we care about. Here that effect is a single access grant. A repeated operator attempt can still appear in activity, and a webhook event ID has its own receipt. The receipt handles repeated delivery of the same message. The grant key handles different messages or people requesting the same business action.

## When the operator has to stop

- A missing link, wrong amount, wrong currency, disputed or refunded payment, or unsupported payment goes to review.
- A payment that hasn’t cleared stays pending. Every attempt uses the provider's current state, so an old webhook can’t undo a settled grant.
- A provider timeout leaves recovery retryable. The app only records a processed webhook when it can commit that outcome.
- Provider verification happens before the local transaction. Stripe and SQLite cannot share a transaction. A refund after the check can occur after the app grants access. Refund or dispute handling after fulfilment belongs to a separate lifecycle.

## Read the tests like incident reports

Start with [the missing-grant test](../test/recovery.test.js). Follow the assertions from locked, to repairable, to granted. Then read the two-connection race test. It holds both asynchronous provider lookups until both requests have reached the same point, releases them, and checks the real SQLite result. Finally, read [the checkout retry test](../test/checkout.test.js) to see why the purchase row is created before the external call.

Run the recovery tests alone with `node --test test/recovery.test.js`. In an isolated experiment, try removing the first access check from `startCheckout` and the access check after the provider lookup. The regression for the stale open-session response should fail for the same reason it failed during development. Restore the checks after the experiment.
