import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, name TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS purchases (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
      amount INTEGER NOT NULL CHECK (amount > 0), currency TEXT NOT NULL,
      session_id TEXT UNIQUE, created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS purchase_account ON purchases(account_id, created_at);
    CREATE TABLE IF NOT EXISTS grants (
      purchase_id TEXT PRIMARY KEY REFERENCES purchases(id), granted_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS webhook_receipts (
      id TEXT PRIMARY KEY, purchase_id TEXT NOT NULL REFERENCES purchases(id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY, purchase_id TEXT NOT NULL REFERENCES purchases(id),
      actor TEXT NOT NULL, outcome TEXT NOT NULL, reason TEXT NOT NULL, occurred_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS audit_purchase ON audit(purchase_id, id);
    CREATE TABLE IF NOT EXISTS demo_payments (
      session_id TEXT PRIMARY KEY REFERENCES purchases(session_id), data TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS browser_sessions (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
      role TEXT NOT NULL, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL
    ) STRICT;
  `);

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const store = {
    transaction,
    close: () => db.close(),
    createAccount(id, name) {
      db.prepare('INSERT INTO accounts VALUES (?, ?) ON CONFLICT(id) DO NOTHING').run(id, name);
      return store.account(id);
    },
    account: id => db.prepare('SELECT * FROM accounts WHERE id = ?').get(id),
    createPurchase(account, amount, currency) {
      const id = randomUUID();
      db.prepare('INSERT INTO purchases VALUES (?, ?, ?, ?, NULL, ?)').run(
        id, account, amount, currency, Date.now()
      );
      return store.purchase(id);
    },
    bindSession(id, sessionId) {
      const result = db.prepare(`
        UPDATE purchases SET session_id = ?
        WHERE id = ? AND (session_id IS NULL OR session_id = ?)
      `).run(sessionId, id, sessionId);
      if (!result.changes) throw new Error('Purchase cannot be linked to this session');
    },
    purchase: id => db.prepare('SELECT * FROM purchases WHERE id = ?').get(id),
    forSession: sessionId => db.prepare('SELECT * FROM purchases WHERE session_id = ?').get(sessionId),
    purchases(account) {
      if (account === null) {
        return db.prepare('SELECT * FROM purchases ORDER BY created_at DESC, rowid DESC LIMIT 30').all();
      }
      return db.prepare(`
        SELECT * FROM purchases WHERE account_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 30
      `).all(account);
    },
    hasGrant: id => Boolean(db.prepare('SELECT 1 FROM grants WHERE purchase_id = ?').get(id)),
    hasAccess: account => Boolean(db.prepare(`
      SELECT 1 FROM grants JOIN purchases ON purchases.id = grants.purchase_id WHERE account_id = ?
    `).get(account)),
    grant(id, at) {
      return Boolean(db.prepare(`
        INSERT INTO grants VALUES (?, ?) ON CONFLICT(purchase_id) DO NOTHING
      `).run(id, at).changes);
    },
    record(id, actor, outcome, reason, at) {
      db.prepare(`
        INSERT INTO audit(purchase_id, actor, outcome, reason, occurred_at) VALUES (?, ?, ?, ?, ?)
      `).run(id, actor, outcome, reason, at);
    },
    audit: id => db.prepare('SELECT * FROM audit WHERE purchase_id = ? ORDER BY audit.id DESC LIMIT 30').all(id),
    seen: id => Boolean(db.prepare('SELECT 1 FROM webhook_receipts WHERE id = ?').get(id)),
    recordEvent(id, purchase) {
      db.prepare('INSERT INTO webhook_receipts VALUES (?, ?)').run(id, purchase);
    },
    saveFixture(payment) {
      db.prepare(`
        INSERT INTO demo_payments VALUES (?, ?)
        ON CONFLICT(session_id) DO UPDATE SET data = excluded.data
      `).run(payment.id, JSON.stringify(payment));
    },
    fixture(id) {
      const row = db.prepare('SELECT data FROM demo_payments WHERE session_id = ?').get(id);
      return row ? JSON.parse(row.data) : null;
    },
    openSession(session) {
      db.prepare('INSERT INTO browser_sessions VALUES (?, ?, ?, ?, ?)').run(
        session.id, session.account_id, session.role, session.csrf, session.expires_at
      );
    },
    session: id => db.prepare('SELECT * FROM browser_sessions WHERE id = ? AND expires_at > ?').get(id, Date.now()),
    closeSession: id => db.prepare('DELETE FROM browser_sessions WHERE id = ?').run(id)
  };
  return store;
}
