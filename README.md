# Stripe Checkout Fulfillment Recovery

Maya pays for Pro, closes Checkout, and opens her account. It still says Free. Support can see that the payment cleared, but the app never saved the row that lets Maya use Pro. Checkout Recovery brings those two records together so support can tell whether a repair is safe, apply it, and see who did what.

This repo contains an offline demo and a Stripe test-mode integration for one sample SaaS. Run the demo first to learn the workflow. Then follow the code and the tests to see what keeps a second operator or a delayed webhook from granting the same purchase twice.

## Run the demo

Install Node.js 24 or newer. From this directory:

```sh
npm ci
npm test
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) and choose **Start demo**. Installing dependencies requires registry access. After that, demo and local test execution require no Stripe account or network service.

1. Maya’s account says **Pro is locked**. The demo has already recorded a synthetic payment.
2. Open **Support console**. The **Ready to repair** row is Maya’s matched purchase. The other row is deliberately missing its purchase reference and stays in **Needs review**.
3. Inspect the matched purchase and read the repair preview. Choose **Apply repair**.
4. Choose **Apply repair again**. The page shows **Already resolved** and **Grant for this purchase** stays at one.
5. Choose **Deliver delayed demo webhook**. The activity shows the delivery outcome and the grant count stays at one.
6. Return to **Customer view** and open the **Pro workspace**. Use **Reset demo** from the support queue to start the incident again. A separate browser profile gets its own copy.

## Learn from the code

| Start here | What to look for |
|---|---|
| [Recovery walkthrough](docs/recovery.md) | Follow Maya’s purchase through reconciliation, preview, fulfilment, the database, and the audit trail. |
| [Regression tests](test/recovery.test.js) | See retries, ambiguous matches, and a webhook and operator racing to grant access. |
| [HTTP tests](test/app.test.js) | See the offline flow, isolated browser sessions, and Stripe SDK signature verification using a local fixture. |
| [Stripe test-mode runbook](docs/stripe-test-mode.md) | Run a real test Checkout, interrupt fulfilment, repair the purchase, and resend the original event. |
| [Release goal and limits](docs/release.md) | See which scenarios are tested and what a real deployment or client integration would need. |

The first build uses Node.js, Express, server-rendered HTML, SQLite, and Stripe’s official Node SDK. SQLite keeps the app self-contained and makes the transaction easy to inspect. The **demo** and **Stripe test** modes use separate default database files under `data/`. See [.env.example](.env.example) for configuration. PowerShell and shell users run the same npm commands.

Planning lives under the repo’s [GitHub Issues](https://github.com/DhananjayThomble/stripe-checkout-fulfillment/issues), starting with [Maya’s incident](https://github.com/DhananjayThomble/stripe-checkout-fulfillment/issues/1).
