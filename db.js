'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_DB_DIR = path.join(__dirname, 'data');
const DEFAULT_DB_PATH = path.join(DEFAULT_DB_DIR, 'mdys_ledger.sqlite');

const ACCOUNT_NAME = 'MDYS Financial Account';
const GENERAL_EVENT_NAME = 'General / Unallocated';

const STARTER_CATEGORIES = [
  { name: 'Member Dues', type: 'DEPOSIT', color: '#047857' },
  { name: 'Donations & Sponsorship', type: 'DEPOSIT', color: '#0f766e' },
  { name: 'Ticket & Registration Fees', type: 'DEPOSIT', color: '#0284c7' },
  { name: 'Venue & Logistics', type: 'EXPENSE', color: '#be123c' },
  { name: 'Food & Refreshments', type: 'EXPENSE', color: '#c2410c' },
  { name: 'Equipment & Supplies', type: 'EXPENSE', color: '#7c3aed' },
  { name: 'Printing & Promotion', type: 'EXPENSE', color: '#b45309' },
  { name: 'Transport & Travel', type: 'EXPENSE', color: '#0369a1' },
  { name: 'Prizes & Awards', type: 'EXPENSE', color: '#be185d' },
  { name: 'Miscellaneous', type: 'BOTH', color: '#475569' }
];

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix) {
  const raw = crypto.randomUUID();
  return prefix ? prefix + '_' + raw : raw;
}

/**
 * Converts `?` positional placeholders to PostgreSQL `$1, $2, ...`
 * while safely ignoring `?` characters inside single-quoted string literals.
 */
function toPgPlaceholders(sql) {
  let out = '';
  let index = 0;
  let inSingleQuote = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "'";
        i += 1;
      } else {
        inSingleQuote = !inSingleQuote;
      }
    } else if (ch === '?' && !inSingleQuote) {
      index += 1;
      out += '$' + index;
    } else {
      out += ch;
    }
  }
  return out;
}

function createSqliteAdapter(dbPath) {
  const resolvedPath = dbPath || DEFAULT_DB_PATH;
  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const raw = new DatabaseSync(resolvedPath);
  raw.exec('PRAGMA foreign_keys = ON;');
  if (resolvedPath !== ':memory:') {
    raw.exec('PRAGMA journal_mode = WAL;');
  }
  raw.exec('PRAGMA busy_timeout = 5000;');

  const adapter = {
    engine: 'sqlite',
    raw: raw,
    async get(sql, ...params) {
      const row = raw.prepare(sql).get(...params);
      return row === undefined ? null : row;
    },
    async all(sql, ...params) {
      return raw.prepare(sql).all(...params);
    },
    async run(sql, ...params) {
      return raw.prepare(sql).run(...params);
    },
    async exec(sql) {
      raw.exec(sql);
    },
    async withTransaction(fn) {
      raw.exec('BEGIN;');
      try {
        const result = await fn(adapter);
        raw.exec('COMMIT;');
        return result;
      } catch (err) {
        try {
          raw.exec('ROLLBACK;');
        } catch (_rbErr) {
          // ignore rollback error
        }
        throw err;
      }
    },
    async close() {
      raw.close();
    }
  };

  return adapter;
}

function createPostgresAdapter(connectionString) {
  // Lazy-require pg so local SQLite development & tests work with zero installs
  const { Pool } = require('pg');
  const isLocal = /^postgres(ql)?:\/\/([^@]+@)?(localhost|127\.0\.0\.1)(:|\/|$)/i.test(connectionString);
  const disableSsl = process.env.DATABASE_SSL === 'false' || isLocal;

  const pool = new Pool({
    connectionString: connectionString,
    ssl: disableSsl ? false : { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30000
  });

  function makeExecutor(client) {
    const executor = {
      engine: 'postgres',
      raw: pool,
      async get(sql, ...params) {
        const res = await client.query(toPgPlaceholders(sql), params);
        return res.rows[0] || null;
      },
      async all(sql, ...params) {
        const res = await client.query(toPgPlaceholders(sql), params);
        return res.rows;
      },
      async run(sql, ...params) {
        const res = await client.query(toPgPlaceholders(sql), params);
        return { changes: res.rowCount || 0 };
      },
      async exec(sql) {
        await client.query(sql);
      },
      async withTransaction(fn) {
        const txClient = await pool.connect();
        try {
          await txClient.query('BEGIN');
          const result = await fn(makeExecutor(txClient));
          await txClient.query('COMMIT');
          return result;
        } catch (err) {
          try {
            await txClient.query('ROLLBACK');
          } catch (_rbErr) {
            // ignore rollback error
          }
          throw err;
        } finally {
          txClient.release();
        }
      },
      async close() {
        await pool.end();
      }
    };
    return executor;
  }

  return makeExecutor(pool);
}

async function openDatabase(options) {
  let adapter;
  if (typeof options === 'string') {
    if (/^postgres(ql)?:\/\//i.test(options)) {
      adapter = createPostgresAdapter(options);
    } else {
      adapter = createSqliteAdapter(options);
    }
  } else {
    const opts = options && typeof options === 'object' ? options : {};
    const pgUrl = opts.databaseUrl || process.env.DATABASE_URL || '';
    if (pgUrl) {
      adapter = createPostgresAdapter(pgUrl);
    } else {
      adapter = createSqliteAdapter(opts.dbPath || process.env.MDYS_DB_PATH || DEFAULT_DB_PATH);
    }
  }

  await migrate(adapter);
  await seedDefaults(adapter);
  return adapter;
}

async function migrate(db) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = await db.get('SELECT version FROM schema_migrations WHERE version = 1');
  if (applied) return;

  const isPg = db.engine === 'postgres';
  const intBig = isPg ? 'BIGINT' : 'INTEGER';
  const ts = nowIso();

  await db.withTransaction(async function (tx) {
    if (isPg) {
      const schemaSql = fs.readFileSync(path.join(__dirname, 'supabase', 'schema.sql'), 'utf8');
      await tx.exec(schemaSql);
      await tx.run(
        'INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?) ON CONFLICT(version) DO NOTHING',
        ts
      );
      return;
    }

    await tx.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        description TEXT NOT NULL DEFAULT '',
        currency TEXT NOT NULL DEFAULT 'USD',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('ADMIN', 'CONTRIBUTOR', 'VIEWER')),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        target_budget_cents ${intBig} CHECK (target_budget_cents IS NULL OR target_budget_cents >= 0),
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CLOSED')),
        start_date TEXT,
        end_date TEXT,
        is_general INTEGER NOT NULL DEFAULT 0 CHECK (is_general IN (0, 1)),
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_events_account_name ON events(account_id, LOWER(name));
      CREATE INDEX IF NOT EXISTS idx_events_status ON events(status);

      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        type TEXT NOT NULL CHECK (type IN ('DEPOSIT', 'EXPENSE', 'BOTH')),
        color TEXT NOT NULL DEFAULT '#475569',
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_categories_active_type ON categories(is_active, type);

      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        category_id TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('DEPOSIT', 'EXPENSE')),
        amount_cents ${intBig} NOT NULL CHECK (amount_cents > 0),
        details TEXT NOT NULL,
        date TEXT NOT NULL,
        reference_note TEXT NOT NULL DEFAULT '',
        created_by TEXT,
        updated_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT,
        FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE RESTRICT,
        FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
        FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_transactions_event_date ON transactions(event_id, date DESC, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category_id);
      CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date DESC, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(type);
      CREATE INDEX IF NOT EXISTS idx_transactions_creator ON transactions(created_by);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        actor_id TEXT,
        actor_name TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_by TEXT,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE VIEW IF NOT EXISTS v_event_summary AS
      SELECT
        e.id, e.account_id, e.name, e.description, e.target_budget_cents,
        e.status, e.start_date, e.end_date, e.is_general, e.created_by,
        u.name AS created_by_name, e.created_at, e.updated_at,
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

      CREATE VIEW IF NOT EXISTS v_account_summary AS
      SELECT
        a.id, a.name, a.description, a.currency, a.created_at, a.updated_at,
        COALESCE(SUM(CASE WHEN t.type = 'DEPOSIT' THEN t.amount_cents ELSE 0 END), 0) AS total_deposits_cents,
        COALESCE(SUM(CASE WHEN t.type = 'EXPENSE' THEN t.amount_cents ELSE 0 END), 0) AS total_expenses_cents,
        COALESCE(SUM(CASE WHEN t.type = 'DEPOSIT' THEN t.amount_cents ELSE -t.amount_cents END), 0) AS net_balance_cents,
        COUNT(t.id) AS transaction_count,
        (SELECT COUNT(*) FROM events e WHERE e.account_id = a.id AND e.status = 'ACTIVE') AS active_events_count,
        (SELECT COUNT(*) FROM events e WHERE e.account_id = a.id) AS total_events_count
      FROM accounts a
      LEFT JOIN transactions t ON t.account_id = a.id
      GROUP BY a.id, a.name, a.description, a.currency, a.created_at, a.updated_at;

      CREATE VIEW IF NOT EXISTS v_category_summary AS
      SELECT
        c.id, c.name, c.type, c.color, c.is_active, c.created_by, c.created_at, c.updated_at,
        COALESCE(SUM(CASE WHEN t.type = 'DEPOSIT' THEN t.amount_cents ELSE 0 END), 0) AS total_deposits_cents,
        COALESCE(SUM(CASE WHEN t.type = 'EXPENSE' THEN t.amount_cents ELSE 0 END), 0) AS total_expenses_cents,
        COUNT(t.id) AS usage_count
      FROM categories c
      LEFT JOIN transactions t ON t.category_id = c.id
      GROUP BY c.id, c.name, c.type, c.color, c.is_active, c.created_by, c.created_at, c.updated_at;
    `);

    await tx.run(
      'INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?) ON CONFLICT(version) DO NOTHING',
      ts
    );
  });
}

async function seedDefaults(db) {
  const ts = nowIso();

  let account = await db.get('SELECT id FROM accounts LIMIT 1');
  if (!account) {
    const accountId = 'acc_mdys_main';
    await db.run(
      `INSERT INTO accounts (id, name, description, currency, created_at, updated_at)
       VALUES (?, ?, ?, 'BDT', ?, ?)`,
      accountId,
      ACCOUNT_NAME,
      'Master community financial account tracking all MDYS deposits, events, and expenditures.',
      ts,
      ts
    );
    account = { id: accountId };
  }

const generalEvent = await db.get(
  "SELECT id FROM events WHERE account_id = ? AND (is_general = 1 OR id = 'evt_general') LIMIT 1",
  account.id
);
  if (!generalEvent) {
  await db.run(
    `INSERT INTO events (id, account_id, name, description, target_budget_cents, status, is_general, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, 'ACTIVE', 1, ?, ?)
     ON CONFLICT (id) DO NOTHING`,
    'evt_general',
    account.id,
    GENERAL_EVENT_NAME,
    'Organization-wide deposits and expenses not assigned to a specific event.',
    ts,
    ts
  );
}

  const categoryCountRow = await db.get('SELECT COUNT(*) AS count FROM categories');
  if (Number(categoryCountRow.count) === 0) {
    for (let i = 0; i < STARTER_CATEGORIES.length; i += 1) {
      const cat = STARTER_CATEGORIES[i];
      await db.run(
        `INSERT INTO categories (id, name, type, color, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        makeId('cat'),
        cat.name,
        cat.type,
        cat.color,
        ts,
        ts
      );
    }
  }

  const setting = await db.get(
    "SELECT key FROM app_settings WHERE key = 'contributor_can_create_categories'"
  );
  if (!setting) {
    await db.run(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ('contributor_can_create_categories', 'false', ?)`,
      ts
    );
  }
}

async function getMainAccount(db) {
  return db.get('SELECT * FROM v_account_summary LIMIT 1');
}

async function getSettings(db) {
  const rows = await db.all('SELECT key, value FROM app_settings');
  const map = {};
  for (let i = 0; i < rows.length; i += 1) {
    map[rows[i].key] = rows[i].value;
  }
  return {
    contributorCanCreateCategories: map.contributor_can_create_categories === 'true'
  };
}

async function setSetting(db, key, value, actorId) {
  const ts = nowIso();
  await db.run(
    `INSERT INTO app_settings (key, value, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = EXCLUDED.value,
       updated_by = EXCLUDED.updated_by,
       updated_at = EXCLUDED.updated_at`,
    key,
    String(value),
    actorId || null,
    ts
  );
}

async function writeAuditLog(db, actor, action, entityType, entityId, summary) {
  await db.run(
    `INSERT INTO audit_logs (id, actor_id, actor_name, actor_role, action, entity_type, entity_id, summary, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    makeId('aud'),
    actor ? actor.id : null,
    actor ? actor.name : 'System',
    actor ? actor.role : 'SYSTEM',
    action,
    entityType,
    entityId || null,
    summary,
    nowIso()
  );
}

function formatMoney(cents) {
  const num = Number(cents || 0) / 100;
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Math.abs(num));
  return (num < 0 ? '-৳' : '৳') + formatted;
}

function formatAccountRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    currency: row.currency,
    totalDepositsCents: Number(row.total_deposits_cents),
    totalExpensesCents: Number(row.total_expenses_cents),
    netBalanceCents: Number(row.net_balance_cents),
    totalDeposits: Number(row.total_deposits_cents) / 100,
    totalExpenses: Number(row.total_expenses_cents) / 100,
    netBalance: Number(row.net_balance_cents) / 100,
    transactionCount: Number(row.transaction_count),
    activeEventsCount: Number(row.active_events_count),
    totalEventsCount: Number(row.total_events_count),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function formatEventRow(row) {
  if (!row) return null;
  const targetBudgetCents = row.target_budget_cents === null || row.target_budget_cents === undefined
    ? null
    : Number(row.target_budget_cents);
  const totalExpensesCents = Number(row.total_expenses_cents);
  const totalDepositsCents = Number(row.total_deposits_cents);
  const netBalanceCents = Number(row.net_balance_cents);
  return {
    id: row.id,
    accountId: row.account_id,
    name: row.name,
    description: row.description,
    targetBudgetCents: targetBudgetCents,
    targetBudget: targetBudgetCents === null ? null : targetBudgetCents / 100,
    budgetRemainingCents: targetBudgetCents === null ? null : targetBudgetCents - totalExpensesCents,
    budgetRemaining: targetBudgetCents === null ? null : (targetBudgetCents - totalExpensesCents) / 100,
    status: row.status,
    startDate: row.start_date || '',
    endDate: row.end_date || '',
    isGeneral: Boolean(Number(row.is_general)),
    createdBy: row.created_by,
    createdByName: row.created_by_name || 'System',
    totalDepositsCents: totalDepositsCents,
    totalExpensesCents: totalExpensesCents,
    netBalanceCents: netBalanceCents,
    totalDeposits: totalDepositsCents / 100,
    totalExpenses: totalExpensesCents / 100,
    netBalance: netBalanceCents / 100,
    transactionCount: Number(row.transaction_count),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function formatCategoryRow(row) {
  if (!row) return null;
  const totalDepositsCents = Number(row.total_deposits_cents || 0);
  const totalExpensesCents = Number(row.total_expenses_cents || 0);
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    color: row.color || '#475569',
    isActive: Boolean(Number(row.is_active)),
    usageCount: Number(row.usage_count || 0),
    totalDepositsCents: totalDepositsCents,
    totalExpensesCents: totalExpensesCents,
    totalDeposits: totalDepositsCents / 100,
    totalExpenses: totalExpensesCents / 100,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function formatTransactionRow(row) {
  if (!row) return null;
  const amountCents = Number(row.amount_cents);
  return {
    id: row.id,
    accountId: row.account_id,
    eventId: row.event_id,
    eventName: row.event_name || '',
    eventStatus: row.event_status || '',
    categoryId: row.category_id,
    categoryName: row.category_name || '',
    categoryColor: row.category_color || '#475569',
    categoryIsActive: row.category_is_active === undefined ? true : Boolean(Number(row.category_is_active)),
    type: row.type,
    amountCents: amountCents,
    amount: amountCents / 100,
    details: row.details,
    date: row.date,
    referenceNote: row.reference_note || '',
    createdBy: row.created_by,
    createdByName: row.created_by_name || 'Unknown user',
    updatedBy: row.updated_by,
    updatedByName: row.updated_by_name || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function formatUserRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    isActive: Boolean(Number(row.is_active)),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

async function queryTransactions(db, filters) {
  const opts = filters && typeof filters === 'object' ? filters : {};
  const conditions = [];
  const params = [];

  if (opts.eventId) {
    conditions.push('t.event_id = ?');
    params.push(opts.eventId);
  }
  if (opts.categoryId) {
    conditions.push('t.category_id = ?');
    params.push(opts.categoryId);
  }
  if (opts.type === 'DEPOSIT' || opts.type === 'EXPENSE') {
    conditions.push('t.type = ?');
    params.push(opts.type);
  }
  if (opts.createdBy) {
    conditions.push('t.created_by = ?');
    params.push(opts.createdBy);
  }
  if (opts.dateFrom) {
    conditions.push('t.date >= ?');
    params.push(opts.dateFrom);
  }
  if (opts.dateTo) {
    conditions.push('t.date <= ?');
    params.push(opts.dateTo);
  }
  if (opts.search && String(opts.search).trim()) {
    const pattern = '%' + String(opts.search).trim().toLowerCase() + '%';
    conditions.push(
      "(LOWER(t.details) LIKE ? OR LOWER(t.reference_note) LIKE ? OR LOWER(c.name) LIKE ? OR LOWER(e.name) LIKE ? OR LOWER(COALESCE(cu.name, '')) LIKE ?)"
    );
    params.push(pattern, pattern, pattern, pattern, pattern);
  }

  const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
  const limitClause = Number.isInteger(opts.limit) && opts.limit > 0
    ? 'LIMIT ' + Math.min(opts.limit, 1000)
    : '';

  const sql = `
    SELECT
      t.*,
      e.name AS event_name,
      e.status AS event_status,
      c.name AS category_name,
      c.color AS category_color,
      c.is_active AS category_is_active,
      cu.name AS created_by_name,
      uu.name AS updated_by_name
    FROM transactions t
    JOIN events e ON e.id = t.event_id
    JOIN categories c ON c.id = t.category_id
    LEFT JOIN users cu ON cu.id = t.created_by
    LEFT JOIN users uu ON uu.id = t.updated_by
    ${whereClause}
    ORDER BY t.date DESC, t.created_at DESC, t.id DESC
    ${limitClause}
  `;

  const rows = await db.all(sql, ...params);
  return rows.map(formatTransactionRow);
}

async function getTransactionById(db, id) {
  const row = await db.get(
    `SELECT
      t.*,
      e.name AS event_name,
      e.status AS event_status,
      c.name AS category_name,
      c.color AS category_color,
      c.is_active AS category_is_active,
      cu.name AS created_by_name,
      uu.name AS updated_by_name
    FROM transactions t
    JOIN events e ON e.id = t.event_id
    JOIN categories c ON c.id = t.category_id
    LEFT JOIN users cu ON cu.id = t.created_by
    LEFT JOIN users uu ON uu.id = t.updated_by
    WHERE t.id = ?`,
    id
  );
  return formatTransactionRow(row);
}

async function listEvents(db, opts) {
  const status = opts && opts.status;
  if (status === 'ACTIVE' || status === 'CLOSED') {
    const rows = await db.all(
      "SELECT * FROM v_event_summary WHERE status = ? ORDER BY is_general ASC, CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END, updated_at DESC, name ASC",
      status
    );
    return rows.map(formatEventRow);
  }
  const rows = await db.all(
    "SELECT * FROM v_event_summary ORDER BY is_general ASC, CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END, updated_at DESC, name ASC"
  );
  return rows.map(formatEventRow);
}

async function getEventById(db, id) {
  return formatEventRow(await db.get('SELECT * FROM v_event_summary WHERE id = ?', id));
}

async function listCategories(db, opts) {
  const includeArchived = !opts || opts.includeArchived !== false;
  const sql = includeArchived
    ? 'SELECT * FROM v_category_summary ORDER BY is_active DESC, LOWER(name) ASC'
    : 'SELECT * FROM v_category_summary WHERE is_active = 1 ORDER BY LOWER(name) ASC';
  const rows = await db.all(sql);
  return rows.map(formatCategoryRow);
}

async function getCategoryById(db, id) {
  return formatCategoryRow(await db.get('SELECT * FROM v_category_summary WHERE id = ?', id));
}

module.exports = {
  DEFAULT_DB_PATH,
  ACCOUNT_NAME,
  GENERAL_EVENT_NAME,
  nowIso,
  makeId,
  toPgPlaceholders,
  openDatabase,
  getMainAccount,
  getSettings,
  setSetting,
  writeAuditLog,
  formatMoney,
  formatAccountRow,
  formatEventRow,
  formatCategoryRow,
  formatTransactionRow,
  formatUserRow,
  queryTransactions,
  getTransactionById,
  listEvents,
  getEventById,
  listCategories,
  getCategoryById
};
