import express from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { newDemo } from './demo.js';
import { createRecovery } from './recovery.js';
import { startCheckout } from './stripe.js';
import { form, layout, purchaseView, queue } from './views.js';

const sessionName = 'checkout_session';
const sessionAge = 4 * 60 * 60 * 1000;
const webhookTypes = new Set([
  'checkout.session.completed', 'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed'
]);
const hash = value => createHash('sha256').update(value).digest();
const randomToken = () => randomBytes(32).toString('hex');
const assetRoot = fileURLToPath(new URL('../public/', import.meta.url));

export function createApp({
  store, mode = 'demo', appUrl = 'http://127.0.0.1:3000', provider,
  customerPassword, operatorPassword, pauseStripeFulfillment = false
}) {
  const app = express();
  const origin = new URL(appUrl);
  const paymentProvider = mode === 'demo' ? { retrieve: async id => store.fixture(id) } : provider;
  const recovery = createRecovery(store, paymentProvider);
  const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: origin.protocol === 'https:', path: '/' };
  const attempts = new Map();
  const formTargets = mode === 'stripe-test' ? "'self' https://checkout.stripe.com" : "'self'";

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': `default-src 'none'; style-src 'self'; form-action ${formTargets}; base-uri 'none'; frame-ancestors 'none'`,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Cache-Control': 'no-store'
    });
    next();
  });

  if (mode === 'stripe-test') {
    app.post('/stripe/webhook', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
      let event;
      try {
        event = provider.verify(req.body, req.get('stripe-signature'));
      } catch {
        return res.status(400).send('Could not verify Stripe event.');
      }
      if (event.livemode !== false) return res.status(400).send('Expected a test event.');
      if (!webhookTypes.has(event.type)) return res.sendStatus(200);
      const checkout = event.data?.object;
      if (typeof event.id !== 'string' || checkout?.object !== 'checkout.session' || typeof checkout.id !== 'string') {
        return res.status(400).send('Expected a Checkout Session.');
      }
      if (pauseStripeFulfillment) return res.sendStatus(503);
      try {
        const result = await recovery.webhook(event.id, checkout.id, checkout.client_reference_id);
        return res.json({ status: result.status });
      } catch {
        return res.status(503).send('Temporary fulfilment failure. Retry this event.');
      }
    });
  }

  app.use(express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 12 }));
  app.use((req, res, next) => {
    const cookie = req.headers.cookie?.split(/;\s*/).find(part => part.startsWith(sessionName + '='));
    const token = cookie?.slice(sessionName.length + 1);
    req.session = /^[0-9a-f]{64}$/.test(token ?? '') ? store.session(token) : undefined;
    if (req.method === 'POST') {
      const browserOrigin = req.get('origin');
      if (req.get('sec-fetch-site') === 'cross-site' || (browserOrigin && browserOrigin !== origin.origin)) {
        return page(req, res, 'Request rejected', '<p>Open the app directly and try again.</p>', 403);
      }
      if (req.session && req.body?.csrf !== req.session.csrf) {
        return page(req, res, 'Request expired', '<p>Reload and try again.</p>', 403);
      }
    }
    next();
  });

  app.use('/styles.css', (req, res) => res.sendFile('styles.css', { root: assetRoot }));
  app.get('/healthz', (req, res) => res.json({ status: 'ok', mode }));

  function page(req, res, title, content, status = 200) {
    return res.status(status).send(layout(title, content, { mode, session: req.session }));
  }

  function signIn(req, res, account, role) {
    if (req.session) store.closeSession(req.session.id);
    const id = randomToken();
    store.openSession({
      id, account_id: account.id, role, csrf: randomToken(), expires_at: Date.now() + sessionAge
    });
    res.cookie(sessionName, id, { ...cookieOptions, maxAge: sessionAge });
  }

  function requireRole(...roles) {
    return (req, res, next) => {
      if (!req.session) return res.redirect(303, '/');
      if (!roles.includes(req.session.role)) return page(req, res, 'Access denied', '<p>This view needs a different role.</p>', 403);
      next();
    };
  }

  app.get('/', (req, res) => {
    if (mode === 'demo') {
      return page(req, res, 'Paid, but still locked',
        '<p>Maya paid for Pro. Follow the mismatch from her account to the support console and back.</p>'
        + form('/demo/start', req.session ? 'Restart incident' : 'Start demo', req.session)
        + (req.session ? '<p><a href="/customer">Continue current demo</a></p>' : ''));
    }
    return page(req, res, 'Sign in',
      form('/login', 'Sign in', req.session, `<label>Role <select name="role">
      <option value="customer">Customer</option><option value="operator">Support operator</option></select></label>
      <label>Password <input type="password" name="password" autocomplete="current-password" required></label>`));
  });

  if (mode === 'demo') {
    app.post('/demo/start', (req, res) => {
      signIn(req, res, newDemo(store), 'demo');
      res.redirect(303, '/customer');
    });
  } else {
    const account = store.createAccount('stripe-test-customer', 'Maya');
    app.post('/login', (req, res) => {
      const now = Date.now();
      for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key);
      const attempt = attempts.get(req.ip) ?? { count: 0, until: now + 60_000 };
      if (attempt.count >= 8) return res.sendStatus(429);
      attempt.count++;
      attempts.set(req.ip, attempt);
      const { role, password } = req.body ?? {};
      const expected = role === 'customer' ? customerPassword : role === 'operator' ? operatorPassword : null;
      const valid = typeof expected === 'string' && typeof password === 'string'
        && timingSafeEqual(hash(password), hash(expected));
      if (!valid) return page(req, res, 'Sign-in failed', '<p><a href="/">Try again</a></p>', 401);
      attempts.delete(req.ip);
      signIn(req, res, account, role);
      return res.redirect(303, role === 'operator' ? '/support' : '/customer');
    });

    app.post('/checkout', requireRole('customer'), async (req, res) => {
      const url = await startCheckout(store, provider, req.session.account_id);
      if (url) return res.redirect(303, url);
      return page(req, res, 'Check your purchase',
        '<p>An existing purchase needs to finish or be checked by support.</p><a href="/customer">Return to your account</a>', 409);
    });
  }

  app.post('/logout', (req, res) => {
    if (req.session) store.closeSession(req.session.id);
    res.clearCookie(sessionName, cookieOptions);
    res.redirect(303, '/');
  });

  app.get('/customer', requireRole('customer', 'demo'), (req, res) => {
    const hasAccess = store.hasAccess(req.session.account_id);
    const status = hasAccess
      ? '<p class="notice">Pro is unlocked.</p><p><a class="button" href="/customer/feature">Open the Pro workspace</a></p>'
      : '<p class="notice">Pro is locked.</p>';
    const action = mode === 'demo' ? '<p>The synthetic checkout is marked paid. <a href="/support">Investigate in the support console</a>.</p>'
      : hasAccess ? '' : form('/checkout', 'Continue to test checkout', req.session);
    page(req, res, 'Maya’s account', status + action + form('/logout', 'Sign out', req.session));
  });

  app.get('/customer/feature', requireRole('customer', 'demo'), (req, res) => {
    if (!store.hasAccess(req.session.account_id)) {
      return page(req, res, 'Pro is locked', '<p>Your account needs an access grant before it can open this feature.</p>', 403);
    }
    return page(req, res, 'Your Pro workspace', '<p>A successful grant opened this customer-only page.</p>');
  });

  const supportOnly = requireRole('operator', 'demo');
  function viewAccount(req) {
    return req.session.role === 'demo' ? req.session.account_id : null;
  }

  function visiblePurchase(req) {
    const purchase = store.purchase(req.params.id);
    return purchase && (viewAccount(req) === null || purchase.account_id === viewAccount(req));
  }

  async function detail(req, res, feedback) {
    const data = await recovery.preview(req.params.id);
    return page(req, res, 'Purchase details',
      '<p><a href="/support">Back to support</a></p>'
      + purchaseView(data, store.audit(req.params.id), req.session, feedback));
  }

  function purchaseOnly(req, res, next) {
    if (!visiblePurchase(req)) return page(req, res, 'Purchase not found', '<p>Return to the support queue.</p>', 404);
    next();
  }

  app.get('/support', supportOnly, async (req, res) => {
    page(req, res, 'Support console', queue(await recovery.scan(viewAccount(req)), req.session)
      + form('/logout', 'Sign out', req.session));
  });
  app.get('/support/:id', supportOnly, purchaseOnly, (req, res) => detail(req, res));
  app.post('/support/:id/repair', supportOnly, purchaseOnly, async (req, res) => {
    const result = await recovery.apply(req.params.id, 'Support operator');
    return detail(req, res, result);
  });
  if (mode === 'demo') {
    app.post('/support/:id/replay', supportOnly, purchaseOnly, async (req, res) => {
      const id = req.params.id;
      const result = await recovery.webhook('evt_demo_' + id, store.purchase(id).session_id);
      return detail(req, res, result);
    });
  }

  app.use((req, res) => page(req, res, 'Page not found', '<p><a href="/">Return home</a></p>', 404));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status === 413) return res.sendStatus(413);
    if (error.status === 400) return res.sendStatus(400);
    return page(req, res, 'Something went wrong', '<p>Try again. If the problem continues, check the payment provider and database.</p>', 503);
  });

  return app;
}
