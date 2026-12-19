import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createApp } from './app.js';
import { openStore } from './store.js';
import { createStripeProvider } from './stripe.js';

const mode = process.env.APP_MODE ?? 'demo';
if (mode !== 'demo' && mode !== 'stripe-test') throw new Error('APP_MODE must be demo or stripe-test.');

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');
const host = process.env.HOST ?? '127.0.0.1';
const appUrl = new URL(process.env.APP_URL ?? `http://127.0.0.1:${port}`);
const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname);
if ((!isLoopback && appUrl.protocol !== 'https:') || !['http:', 'https:'].includes(appUrl.protocol)) {
  throw new Error('APP_URL must use HTTPS outside loopback.');
}
const customerPassword = process.env.CUSTOMER_PASSWORD;
const operatorPassword = process.env.OPERATOR_PASSWORD;
if (mode === 'stripe-test' && (
  !customerPassword || !operatorPassword || customerPassword === operatorPassword
  || customerPassword.length < 16 || operatorPassword.length < 16
)) {
  throw new Error('Set distinct customer and operator passwords of at least 16 characters.');
}

const provider = mode === 'stripe-test' ? createStripeProvider({
  key: process.env.STRIPE_SECRET_KEY, secret: process.env.STRIPE_WEBHOOK_SECRET, appUrl: appUrl.origin
}) : undefined;
const path = resolve(process.env.DATABASE_PATH ?? `data/${mode}.sqlite`);
mkdirSync(dirname(path), { recursive: true });
const store = openStore(path);
const server = createApp({
  store, mode, provider, appUrl: appUrl.origin, customerPassword, operatorPassword,
  pauseStripeFulfillment: process.env.STRIPE_PAUSE_FULFILLMENT === '1'
}).listen(port, host, () => console.log(`Checkout Recovery ready at ${appUrl.origin} (${mode})`));

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => server.close(() => store.close()));
}
