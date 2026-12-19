# Verify with Stripe test mode

You need access to a Stripe sandbox and the [Stripe CLI](https://docs.stripe.com/stripe-cli). The project uses test credentials and sandbox payments throughout this walkthrough.

## Normal payment through the webhook

1. Sign in to the Stripe CLI and run the listener in a separate terminal:

   ```sh
   stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed --forward-to 127.0.0.1:3000/stripe/webhook
   ```

2. Copy `.env.example` to `.env`. Set `APP_MODE=stripe-test`, set `STRIPE_SECRET_KEY` to a sandbox secret key and `STRIPE_WEBHOOK_SECRET` to the signing secret printed by the listener. Set distinct `CUSTOMER_PASSWORD` and `OPERATOR_PASSWORD` values of at least 16 characters. Leave `STRIPE_PAUSE_FULFILLMENT` unset. Use a new `DATABASE_PATH` for each independent walkthrough so that the sample account starts locked.
3. Run `npm start`. Open the configured `APP_URL`, default `http://127.0.0.1:3000`. Sign in as **Customer** and choose **Continue to test checkout**. Use a [Stripe test card](https://docs.stripe.com/testing#cards). Stripe should show success and the CLI should show a successful webhook response. Refresh Maya’s account to verify access. The redirect back from Checkout does not trigger any access write.

## Recover after a missed delivery

Use an empty database for this scenario. Register a **sandbox** webhook endpoint at `/stripe/webhook` on an HTTPS deployment or tunnel you control. Use that destination’s own signing secret with the app. Enable the three Checkout events above. If using a tunnel, set `APP_URL` to its HTTPS origin, open the app through that origin, and use it throughout the walkthrough.

1. Start the app with `STRIPE_PAUSE_FULFILLMENT=1`. Complete a normal test Checkout as Maya. The webhook responds with HTTP 503 and access stays locked.
2. Open a separate browser profile, sign in as **Support operator**, and open the queue. The scan should see the paid Session even though the webhook failed. Inspect the matched purchase, preview it, and apply the repair.
3. Set `STRIPE_PAUSE_FULFILLMENT=0` and restart with the same database. In Stripe Workbench, find the original `checkout.session.completed` event for this Checkout Session and resend it to the registered endpoint. Confirm a successful delivery, a single grant, and a webhook activity entry showing **Already resolved**. A second resend must leave the grant count unchanged. Refresh Maya’s customer page and open the Pro workspace.

If verification fails, compare the Session IDs and the destination’s signing secret first. A CLI listener’s signing secret and a registered destination’s secret belong to different endpoints. If a payment is still pending, verify the current Checkout status in the sandbox before attempting a repair.

The automated suite tests SDK signature handling against a generated local fixture and runs the reconciliation and grant logic against SQLite. Record the date, Session ID, event ID, and observed outcome after the sandbox run. Keep keys and signing secrets out of that record.
