# MDYS Financial Account — Community Ledger

A full-stack, role-based community financial ledger built with **Node.js**, **dual-mode SQL storage** (`node:sqlite` locally, **Supabase PostgreSQL** in production), and an accessible, dependency-free web frontend.

Balances are computed strictly as a **single source of truth** through SQL views using integer cents — never duplicated in editable balance columns.

---

## Features

- **Single Master Account & Event Sub-Ledgers:** Track one master account (`MDYS Financial Account`) with unlimited Events (`ACTIVE` / `CLOSED`), optional target budgets, and a default `General / Unallocated` event.
- **Dynamic Category Management:** Database-backed categories (`DEPOSIT` | `EXPENSE` | `BOTH`) with case-insensitive uniqueness, color swatches, usage counts, and safe archiving so historical transactions never break.
- **Role-Based Access Control (RBAC):** Enforced on **both** the REST API and the UI (`ADMIN`, `CONTRIBUTOR`, `VIEWER`).
- **Smooth Transaction Entry:** Multi-line required transaction details, positive integer-cent amount validation, optional receipt/reference notes, pre-scoped Event Detail entry, and inline **+ Create New Category** inside the modal (preserving form state).
- **Reporting & Governance:** Live KPI rollups, category spending breakdown, multi-filter search (event, category, type, creator, date range), formula-safe CSV exports, and full audit logging.
- **Zero-Friction Local Dev:** Runs immediately offline using Node 24's built-in `node:sqlite`, or connects to **Supabase PostgreSQL** via `DATABASE_URL` in production.

---

## Architecture & Data Model

```mermaid
erDiagram
  ACCOUNTS ||--o{ EVENTS : contains
  ACCOUNTS ||--o{ TRANSACTIONS : records
  EVENTS ||--o{ TRANSACTIONS : groups
  CATEGORIES ||--o{ TRANSACTIONS : classifies
  USERS ||--o{ SESSIONS : owns
  USERS ||--o{ TRANSACTIONS : creates
  USERS ||--o{ AUDIT_LOGS : triggers

  ACCOUNTS {
    text id PK
    text name UK
    text description
    text currency
  }
  EVENTS {
    text id PK
    text account_id FK
    text name
    bigint target_budget_cents
    text status "ACTIVE | CLOSED"
    int is_general
  }
  CATEGORIES {
    text id PK
    text name UK
    text type "DEPOSIT | EXPENSE | BOTH"
    text color
    int is_active
  }
  TRANSACTIONS {
    text id PK
    text account_id FK
    text event_id FK
    text category_id FK
    text type "DEPOSIT | EXPENSE"
    bigint amount_cents "CHECK > 0"
    text details
    text date
    text reference_note
    text created_by FK
  }
  USERS {
    text id PK
    text name
    text email UK
    text password_hash
    text role "ADMIN | CONTRIBUTOR | VIEWER"
    int is_active
  }
  SESSIONS {
    text token_hash PK
    text user_id FK
    text expires_at
  }
  AUDIT_LOGS {
    text id PK
    text actor_id FK
    text action
    text entity_type
    text summary
    text created_at
  }
```

Rollup views computed live from `transactions`:
- `v_account_summary` — Total deposits, total expenditure, net balance, transaction count, active/total event counts.
- `v_event_summary` — Per-event deposits, expenditure, net balance, target budget, transaction count.
- `v_category_summary` — Per-category usage count, total deposits, total expenditure.

---

## Role Permissions Matrix

| Action | `ADMIN` | `CONTRIBUTOR` | `VIEWER` |
|---|:---:|:---:|:---:|
| View dashboard, events & transactions | Yes | Yes | Yes |
| Create transactions (`ACTIVE` events) | Yes | Yes | No |
| Create transactions (`CLOSED` events) | Yes | No | No |
| Edit / delete transactions | Yes | No | No |
| Create / edit / close / delete empty events | Yes | No | No |
| Create categories | Yes | Optional* | No |
| Edit / archive / delete unused categories | Yes | No | No |
| Manage users, roles & settings | Yes | No | No |
| Export CSV & view audit log | Yes | No | No |

*\*Controlled by Admin setting: **Allow Contributors to create new categories** (default: OFF).*

---

## Security Highlights

- **Password hashing:** `crypto.scryptSync` with per-user 16-byte random salt and `crypto.timingSafeEqual`.
- **Sessions:** Opaque 32-byte random tokens stored as SHA-256 hashes in the database; `HttpOnly; SameSite=Lax` cookies with `Secure` automatically enabled behind HTTPS proxies.
- **CSRF defense:** Same-origin validation on mutating requests (proxy-aware via `x-forwarded-host`).
- **SQL & XSS safety:** Parameterized queries everywhere (no SQL string interpolation) and DOM rendering strictly via `textContent` / `createElement` (zero `innerHTML`).
- **CSV injection protection:** Neutralizes spreadsheet formulas (`=`, `+`, `-`, `@`, `\t`, `\r`) before export.
- **First-run lockout:** Initial Admin setup endpoint (`/api/auth/setup`) automatically locks (`403`) once the first Admin account exists.

---

## Local Quick Start (Zero External Services)

Requires **Node.js >= 22.5** (tested on Node 24).

```bash
node server.js
```

Open `http://127.0.0.1:3000`:
1. On first run, complete the **Initial Admin Setup** form.
2. Data is saved locally to `data/mdys_ledger.sqlite` (ignored by `.gitignore`).

Run checks and tests:

```bash
npm run check
npm test
```

*(On Windows PowerShell if `npm.ps1` is blocked by execution policy, use `npm.cmd test` or run `node --test tests/finance.test.js tests/ledger.test.js`.)*

---

## Key API Endpoints

- `GET /api/health` — Public health check (`{ status: "ok", database: "sqlite" | "postgres" }`)
- `GET /api/auth/status`, `POST /api/auth/setup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `GET /api/dashboard`, `PATCH /api/account`
- `GET/POST /api/events`, `GET/PATCH/DELETE /api/events/:id`
- `GET/POST /api/categories`, `PATCH/DELETE /api/categories/:id`
- `GET/POST /api/transactions`, `GET/PATCH/DELETE /api/transactions/:id`
- `GET/POST /api/users`, `PATCH /api/users/:id`
- `PATCH /api/settings`, `GET /api/audit-logs`, `GET /api/exports/csv`

---

## Free Production Deployment Guide (GitHub + Supabase + Render — \$0, No Card Required)

### Step 1: Push this project to GitHub
1. Create a new repository on GitHub (e.g., `mdys-financial-ledger`).
2. Confirm `data/` is ignored (already listed in `.gitignore` so your private local database is never uploaded).
3. In your project folder, run:
   ```powershell
   git init
   git add .
   git status   # verify data/ and .env do NOT appear!
   git commit -m "Initial commit: MDYS Financial Account ledger"
   git branch -M main
   git remote add origin https://github.com/<your-username>/mdys-financial-ledger.git
   git push -u origin main
   ```

### Step 2: Set up Supabase PostgreSQL (Free)
1. Log in to [Supabase](https://supabase.com/dashboard) and create a **New Project** (choose the **Free** plan, pick a region close to you, and save the **Database Password** safely).
2. Click **Connect** at the top of the dashboard → open the **Session pooler** tab (important: Render Free uses IPv4, so use **Session pooler**, *not* Direct connection).
3. Copy the connection URI:
   ```text
   postgresql://postgres.<project-ref>:<YOUR-DB-PASSWORD>@aws-0-<region>.pooler.supabase.com:5432/postgres
   ```
4. *(Optional)* Open **SQL Editor** in Supabase and run [`supabase/schema.sql`](supabase/schema.sql) — or skip it, because `server.js` automatically runs the exact same migration on first boot!

### Step 3 (Optional): Migrate your existing local data to Supabase
To move your existing local Admin account, events, and transactions into Supabase:
```powershell
npm.cmd install
$env:DATABASE_URL="postgresql://postgres.<project-ref>:<YOUR-DB-PASSWORD>@aws-0-<region>.pooler.supabase.com:5432/postgres"
node scripts/migrate-sqlite-to-pg.js
```

### Step 4: Deploy on Render (Free Web Service)
1. Sign in to [Render](https://render.com) with your GitHub account (no credit card required for the Free tier).
2. Click **New + → Web Service** and select your `mdys-financial-ledger` repository.
3. Render automatically detects `render.yaml` (or enter manually):
   - **Runtime:** `Node`
   - **Plan:** `Free`
   - **Build Command:** `npm install`
   - **Start Command:** `node server.js`
   - **Health Check Path:** `/api/health`
4. Add environment variables:
   - `NODE_ENV` = `production`
   - `HOST` = `0.0.0.0`
   - `DATABASE_SSL` = `true`
   - `DATABASE_URL` = *(paste your Supabase Session Pooler URI)*
5. Click **Create Web Service**. Once live, open your `https://<app-name>.onrender.com` URL:
   - If you migrated local data in Step 3, sign in with your existing Admin email & password.
   - If you started fresh, complete the **Initial Admin Setup** screen once, then invite community members from **Admin → Add User**.

### Free-Tier Notes
- **Render Free** sleeps after ~15 minutes of inactivity (the first request after idle takes ~30–60s to wake up).
- **Supabase Free** pauses after 7 days with zero database activity (click **Resume project** in the Supabase dashboard to wake it; your data is preserved).
- Periodically download a backup via **Admin → Export Main Account CSV**.

---

## Project Structure

```text
├── server.js                        # Thin entrypoint: loads db, wires router & static handler
├── db.js                            # Unified async DB adapter (SQLite local / Postgres prod, BDT)
├── auth.js                          # scrypt password hashing, DB sessions, secure cookies
├── src/
│   ├── server/
│   │   ├── http.js                  # JSON/CSV helpers, body parser, proxy-aware origin & HTTPS checks
│   │   ├── router.js                # REST API route handlers, RBAC, audit logging, CSV export
│   │   └── static.js                # Serves src/public/* and maps /finance.js -> src/shared/finance.js
│   ├── shared/
│   │   └── finance.js               # Shared validation, integer-cent math, CSV builder, BDT (৳) formatters
│   └── public/
│       ├── index.html               # Multi-view accessible frontend shell
│       ├── styles.css               # Responsive daylight ledger styles
│       └── app.js                   # API-driven UI, filters, modals, RBAC visibility
├── tests/
│   ├── finance.test.js              # Pure domain logic tests
│   └── ledger.test.js               # End-to-end API, RBAC, accounting & audit integration tests
├── supabase/schema.sql              # PostgreSQL schema & rollup views
├── scripts/migrate-sqlite-to-pg.js  # One-time local SQLite -> Supabase migration tool
├── render.yaml                      # Render free-tier deploy blueprint
└── .github/workflows/ci.yml         # GitHub Actions syntax + test workflow
```

## License

MIT
