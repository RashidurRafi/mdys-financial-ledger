'use strict';

/**
 * One-time idempotent migration script: local SQLite -> Supabase PostgreSQL.
 *
 * Usage (PowerShell):
 *   npm install
 *   $env:DATABASE_URL="postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres"
 *   node scripts/migrate-sqlite-to-pg.js
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const dbMod = require('../db.js');

async function main() {
  const sqlitePath = process.env.MDYS_DB_PATH || dbMod.DEFAULT_DB_PATH;
  const pgUrl = process.env.DATABASE_URL;

  if (!pgUrl || !/^postgres(ql)?:\/\//i.test(pgUrl)) {
    console.error('Error: Set DATABASE_URL to your Supabase PostgreSQL Session Pooler connection string first.');
    process.exit(1);
  }
  if (!fs.existsSync(sqlitePath)) {
    console.error('Error: Local SQLite database not found at:', path.resolve(sqlitePath));
    process.exit(1);
  }

  console.log('Opening local SQLite:', sqlitePath);
  const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });
  const pgDb = await dbMod.openDatabase({ databaseUrl: pgUrl });

  try {
    const accounts = sqlite.prepare('SELECT * FROM accounts').all();
    const users = sqlite.prepare('SELECT * FROM users').all();
    const events = sqlite.prepare('SELECT * FROM events').all();
    const categories = sqlite.prepare('SELECT * FROM categories').all();
    const transactions = sqlite.prepare('SELECT * FROM transactions').all();
    const auditLogs = sqlite.prepare('SELECT * FROM audit_logs').all();
    const settings = sqlite.prepare('SELECT * FROM app_settings').all();

    await pgDb.withTransaction(async function (tx) {
      for (const a of accounts) {
        await tx.run(
          `INSERT INTO accounts (id, name, description, currency, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO NOTHING`,
          a.id, a.name, a.description, a.currency, a.created_at, a.updated_at
        );
      }

      for (const u of users) {
        await tx.run(
          `INSERT INTO users (id, name, email, password_hash, role, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO NOTHING`,
          u.id, u.name, u.email, u.password_hash, u.role, u.is_active, u.created_at, u.updated_at
        );
      }

      for (const e of events) {
        await tx.run(
          `INSERT INTO events (
            id, account_id, name, description, target_budget_cents, status, start_date, end_date, is_general, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (id) DO NOTHING`,
          e.id, e.account_id, e.name, e.description, e.target_budget_cents,
          e.status, e.start_date, e.end_date, e.is_general, e.created_by, e.created_at, e.updated_at
        );
      }

      for (const c of categories) {
        await tx.run(
          `INSERT INTO categories (id, name, type, color, is_active, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO NOTHING`,
          c.id, c.name, c.type, c.color, c.is_active, c.created_by, c.created_at, c.updated_at
        );
      }

      for (const t of transactions) {
        await tx.run(
          `INSERT INTO transactions (
            id, account_id, event_id, category_id, type, amount_cents, details, date, reference_note, created_by, updated_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (id) DO NOTHING`,
          t.id, t.account_id, t.event_id, t.category_id, t.type, t.amount_cents,
          t.details, t.date, t.reference_note, t.created_by, t.updated_by, t.created_at, t.updated_at
        );
      }

      for (const l of auditLogs) {
        await tx.run(
          `INSERT INTO audit_logs (id, actor_id, actor_name, actor_role, action, entity_type, entity_id, summary, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO NOTHING`,
          l.id, l.actor_id, l.actor_name, l.actor_role, l.action, l.entity_type, l.entity_id, l.summary, l.created_at
        );
      }

      for (const s of settings) {
        await tx.run(
          `INSERT INTO app_settings (key, value, updated_by, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET
             value = EXCLUDED.value,
             updated_by = EXCLUDED.updated_by,
             updated_at = EXCLUDED.updated_at`,
          s.key, s.value, s.updated_by, s.updated_at
        );
      }
    });

    console.log('Migration complete:');
    console.log('  accounts:    ', accounts.length);
    console.log('  users:       ', users.length);
    console.log('  events:      ', events.length);
    console.log('  categories:  ', categories.length);
    console.log('  transactions:', transactions.length);
    console.log('  audit_logs:  ', auditLogs.length);
    console.log('  settings:    ', settings.length);
  } finally {
    sqlite.close();
    await pgDb.close();
  }
}

main().catch(function (err) {
  console.error('Migration failed:', err);
  process.exit(1);
});
