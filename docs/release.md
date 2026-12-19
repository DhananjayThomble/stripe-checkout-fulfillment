# Release goal

Deliver the scope described in issues #1–#15. A new contributor can run Maya’s incident, repair it safely, and explain the decisions using runnable tests.

## Verified locally

- Offline mode reproduces the paid-but-locked incident and lets a fresh browser session repeat it.
- Payment evidence is checked again before repair. Pending, mismatched and blocked payments cannot grant access.
- Repair and webhook requests share a transaction-backed grant operation. Tests cover simultaneous requests, delayed events, duplicate delivery, lookup failures and creation retries.
- Automated HTTP tests cover the operator and customer flow, demo isolation, requested session boundaries and Stripe SDK signature verification.

## Release checkpoint

The remaining integration evidence is a completed [sandbox run](stripe-test-mode.md) with a real Checkout and resend. A signed local event is evidence of the route and SDK verification. A real sandbox event is evidence of the provider-to-app path. Keep issue #15 open until there is evidence for both test scenarios.

This is the scoped reference SaaS. It uses one test customer, one feature, one payment provider, a recent-purchases queue, and an operator-triggered scan. Run demo mode locally to explore the flow. For sandbox verification use a dedicated instance and a persistent database volume. Generate separate strong test passwords and use HTTPS if exposing it. Keep Stripe test credentials on the server.

A commercial deployment would also need tenant and user provisioning, operator identity per person, expiry and cleanup for browser sessions and demo data, backup and restore, health monitoring that checks dependencies, bounded background reconciliation across the full purchase history, and billing lifecycle policies covering refunds and disputes after fulfilment. A client integration would replace the sample app’s purchase and grant tables with an integration that has equivalent identity and idempotency guarantees.
