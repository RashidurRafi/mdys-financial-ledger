-- MDYS Financial Account — PostgreSQL Schema (Supabase compatible)
-- Note: server.js also runs this migration idempotently on startup,
-- so you can either run it in Supabase SQL Editor or let the server create it automatically.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'USD',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_name_lower ON accounts(LOWER(name));

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ADMIN', 'CONTRIBUTOR', 'VIEWER')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users(LOWER(email));

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  target_budget_cents BIGINT CHECK (target_budget_cents IS NULL OR target_budget_cents >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CLOSED')),
  start_date TEXT,
  end_date TEXT,
  is_general INTEGER NOT NULL DEFAULT 0 CHECK (is_general IN (0, 1)),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_account_name_lower ON events(account_id, LOWER(name));
CREATE INDEX IF NOT EXISTS idx_events_status ON events(status);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('DEPOSIT', 'EXPENSE', 'BOTH')),
  color TEXT NOT NULL DEFAULT '#475569',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_name_lower ON categories(LOWER(name));
CREATE INDEX IF NOT EXISTS idx_categories_active_type ON categories(is_active, type);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN ('DEPOSIT', 'EXPENSE')),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  details TEXT NOT NULL,
  date TEXT NOT NULL,
  reference_note TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_transactions_event_date ON transactions(event_id, date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category_id);
CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(type);
CREATE INDEX IF NOT EXISTS idx_transactions_creator ON transactions(created_by);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL
);

CREATE OR REPLACE VIEW v_event_summary AS
SELECT
  e.id,
  e.account_id,
  e.name,
  e.description,
  e.target_budget_cents,
  e.status,
  e.start_date,
  e.end_date,
  e.is_general,
  e.created_by,
  u.name AS created_by_name,
  e.created_at,
  e.updated_at,
  COALESCE(SUM(CASE WHEN t.type = 'DEPOSIT' THEN t.amount_cents ELSE 0 END), 0) AS total_deposits_cents,
  COALESCE(SUM(CASE WHEN t.type = 'EXPENSE' THEN t.amount_cents ELSE 0 END), 0) AS total_expenses_cents,
  COALESCE(SUM(CASE WHEN t.type = 'DEPOSIT' THEN t.amount_cents ELSE -t.amount_cents END), 0) AS net_balance_cents,
  COUNT(t.id) AS transaction_count
FROM events e
LEFT JOIN transactions t ON t.event_id = e.id
LEFT JOIN users u ON u.id = e.created_by
GROUP BY
  e.id, e.account_id, e.name, e.description, e.target_budget_cents,
  e.status, e.start_date, e.end_date, e.is_general, e.created_by,
  u.name, e.created_at, e.updated_at;

CREATE OR REPLACE VIEW v_account_summary AS
SELECT
  a.id,
  a.name,
  a.description,
  a.currency,
  a.created_at,
  a.updated_at,
  COALESCE(SUM(CASE WHEN t.type = 'DEPOSIT' THEN t.amount_cents ELSE 0 END), 0) AS total_deposits_cents,
  COALESCE(SUM(CASE WHEN t.type = 'EXPENSE' THEN t.amount_cents ELSE 0 END), 0) AS total_expenses_cents,
  COALESCE(SUM(CASE WHEN t.type = 'DEPOSIT' THEN t.amount_cents ELSE -t.amount_cents END), 0) AS net_balance_cents,
  COUNT(t.id) AS transaction_count,
  (SELECT COUNT(*) FROM events e WHERE e.account_id = a.id AND e.status = 'ACTIVE') AS active_events_count,
  (SELECT COUNT(*) FROM events e WHERE e.account_id = a.id) AS total_events_count
FROM accounts a
LEFT JOIN transactions t ON t.account_id = a.id
GROUP BY a.id, a.name, a.description, a.currency, a.created_at, a.updated_at;

CREATE OR REPLACE VIEW v_category_summary AS
SELECT
  c.id,
  c.name,
  c.type,
  c.color,
  c.is_active,
  c.created_by,
  c.created_at,
  c.updated_at,
  COALESCE(SUM(CASE WHEN t.type = 'DEPOSIT' THEN t.amount_cents ELSE 0 END), 0) AS total_deposits_cents,
  COALESCE(SUM(CASE WHEN t.type = 'EXPENSE' THEN t.amount_cents ELSE 0 END), 0) AS total_expenses_cents,
  COUNT(t.id) AS usage_count
FROM categories c
LEFT JOIN transactions t ON t.category_id = c.id
GROUP BY c.id, c.name, c.type, c.color, c.is_active, c.created_by, c.created_at, c.updated_at;
