'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { URL } = require('node:url');

const core = require('./finance.js');
const dbMod = require('./db.js');
const auth = require('./auth.js');

const STATIC_FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/finance.js', { file: 'finance.js', type: 'application/javascript; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'application/javascript; charset=utf-8' }]
]);

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

function sendJson(res, status, payload, extraHeaders) {
  const body = JSON.stringify(payload);
  const headers = Object.assign(
    {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': Buffer.byteLength(body)
    },
    extraHeaders || {}
  );
  res.writeHead(status, headers);
  res.end(body);
}

function sendError(res, status, message, fields) {
  const payload = { error: message };
  if (fields && Object.keys(fields).length > 0) {
    payload.fields = fields;
  }
  sendJson(res, status, payload);
}

function sendCsv(res, filename, csvContent) {
  const safeName = String(filename || 'mdys-ledger.csv').replace(/[^a-zA-Z0-9._-]/g, '_');
  const body = '\uFEFF' + csvContent;
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="' + safeName + '"',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise(function (resolve, reject) {
    let total = 0;
    const chunks = [];
    req.on('data', function (chunk) {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', function () {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('INVALID_JSON'));
          return;
        }
        resolve(parsed);
      } catch (_err) {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function isSecureRequest(req) {
  const protoHeader = req.headers['x-forwarded-proto'];
  if (typeof protoHeader === 'string' && protoHeader.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  return Boolean(req.socket && req.socket.encrypted);
}

function getRequestHost(req) {
  const fwdHost = req.headers['x-forwarded-host'];
  if (typeof fwdHost === 'string' && fwdHost.trim()) {
    return fwdHost.split(',')[0].trim();
  }
  return req.headers.host || '';
}

function isSameOriginMutationAllowed(req) {
  const method = req.method;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser clients (curl/tests)
  const expectedHost = getRequestHost(req);
  if (!expectedHost) return false;
  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host === expectedHost;
  } catch (_err) {
    return false;
  }
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: Boolean(user.isActive),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt
  };
}

function isUniqueConstraintError(err) {
  if (!err) return false;
  if (err.code === '23505') return true; // PostgreSQL unique_violation
  return typeof err.message === 'string' && /UNIQUE constraint failed/i.test(err.message);
}

async function countUsers(db) {
  const row = await db.get('SELECT COUNT(*) AS count FROM users');
  return Number(row.count);
}

async function countActiveAdmins(db) {
  const row = await db.get("SELECT COUNT(*) AS count FROM users WHERE role = 'ADMIN' AND is_active = 1");
  return Number(row.count);
}

function categoryMatchesTxType(categoryType, txType) {
  return categoryType === 'BOTH' || categoryType === txType;
}

async function maybeSeedEnvAdmin(db) {
  const email = process.env.MDYS_ADMIN_EMAIL;
  const password = process.env.MDYS_ADMIN_PASSWORD;
  const name = process.env.MDYS_ADMIN_NAME || 'MDYS Admin';
  if (!email || !password) return;
  if ((await countUsers(db)) > 0) return;

  const validated = auth.validateUserCredentials(
    { name: name, email: email, password: password },
    { requireName: true, requirePassword: true }
  );
  if (!validated.valid) return;

  const ts = dbMod.nowIso();
  const id = dbMod.makeId('usr');
  await db.run(
    `INSERT INTO users (id, name, email, password_hash, role, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'ADMIN', 1, ?, ?)`,
    id,
    validated.value.name,
    validated.value.email,
    auth.hashPassword(validated.value.password),
    ts,
    ts
  );
}

async function createAppServer(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const db = opts.db || await dbMod.openDatabase({
    databaseUrl: opts.databaseUrl,
    dbPath: opts.dbPath
  });
  const ownsDb = !opts.db;
  const staticRoot = path.resolve(__dirname);

  await maybeSeedEnvAdmin(db);

  async function requireAuth(req, res) {
    const user = await auth.getAuthenticatedUser(db, req);
    if (!user) {
      sendError(res, 401, 'Authentication required. Please sign in to access the ledger.');
      return null;
    }
    return user;
  }

  async function requireRole(req, res, allowedRoles) {
    const user = await requireAuth(req, res);
    if (!user) return null;
    if (!auth.hasRole(user, allowedRoles)) {
      sendError(res, 403, 'You do not have permission to perform this action.');
      return null;
    }
    return user;
  }

  async function handleApi(req, res, parsedUrl) {
    const pathname = parsedUrl.pathname;
    const method = req.method;
    const secureCookie = isSecureRequest(req);

    // Public health check for Render / uptime monitors
    if (pathname === '/api/health' && method === 'GET') {
      await db.get('SELECT 1 AS ok');
      sendJson(res, 200, { status: 'ok', database: db.engine });
      return;
    }

    if (!isSameOriginMutationAllowed(req)) {
      sendError(res, 403, 'Cross-origin request rejected.');
      return;
    }

    // ─── Auth Routes ───────────────────────────────────────────────
    if (pathname === '/api/auth/status' && method === 'GET') {
      const needsSetup = (await countUsers(db)) === 0;
      const user = await auth.getAuthenticatedUser(db, req);
      const settings = await dbMod.getSettings(db);
      sendJson(res, 200, {
        needsSetup: needsSetup,
        authenticated: Boolean(user),
        user: sanitizeUser(user),
        settings: settings
      });
      return;
    }

    if (pathname === '/api/auth/setup' && method === 'POST') {
      if ((await countUsers(db)) > 0) {
        sendError(res, 403, 'Initial setup is already complete. Ask an Admin to create your account.');
        return;
      }
      const body = await readJsonBody(req);
      const check = auth.validateUserCredentials(body, { requireName: true, requirePassword: true });
      if (!check.valid) {
        sendError(res, 400, 'Please fix the highlighted fields.', check.errors);
        return;
      }
      const ts = dbMod.nowIso();
      const userId = dbMod.makeId('usr');
      await db.run(
        `INSERT INTO users (id, name, email, password_hash, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'ADMIN', 1, ?, ?)`,
        userId,
        check.value.name,
        check.value.email,
        auth.hashPassword(check.value.password),
        ts,
        ts
      );

      const userRow = await db.get('SELECT * FROM users WHERE id = ?', userId);
      const user = dbMod.formatUserRow(userRow);
      const session = await auth.createSession(db, userId);

      await dbMod.writeAuditLog(db, user, 'USER_SETUP', 'USER', userId, 'Initialized first Admin account (' + user.email + ')');

      sendJson(
        res,
        201,
        { user: user, settings: await dbMod.getSettings(db) },
        { 'Set-Cookie': auth.buildSessionCookie(session.token, auth.SESSION_TTL_MS / 1000, secureCookie) }
      );
      return;
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      const body = await readJsonBody(req);
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!email || !password) {
        sendError(res, 400, 'Email and password are required.');
        return;
      }

      const row = await db.get('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', email);
      if (!row || !Number(row.is_active) || !auth.verifyPassword(password, row.password_hash)) {
        sendError(res, 401, 'Invalid email or password.');
        return;
      }

      const user = dbMod.formatUserRow(row);
      const session = await auth.createSession(db, user.id);

      sendJson(
        res,
        200,
        { user: user, settings: await dbMod.getSettings(db) },
        { 'Set-Cookie': auth.buildSessionCookie(session.token, auth.SESSION_TTL_MS / 1000, secureCookie) }
      );
      return;
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const token = auth.extractToken(req);
      if (token) {
        await auth.deleteSession(db, token);
      }
      sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': auth.buildSessionCookie('', 0, secureCookie) }
      );
      return;
    }

    if (pathname === '/api/auth/me' && method === 'GET') {
      const user = await requireAuth(req, res);
      if (!user) return;
      sendJson(res, 200, { user: sanitizeUser(user), settings: await dbMod.getSettings(db) });
      return;
    }

    // ─── Dashboard & Account ───────────────────────────────────────
    if (pathname === '/api/dashboard' && method === 'GET') {
      const user = await requireAuth(req, res);
      if (!user) return;
      const [accountRow, events, categories, recentTransactions, creatorRows, settings] = await Promise.all([
        dbMod.getMainAccount(db),
        dbMod.listEvents(db),
        dbMod.listCategories(db, { includeArchived: true }),
        dbMod.queryTransactions(db, { limit: 25 }),
        db.all('SELECT id, name, role, is_active FROM users ORDER BY LOWER(name) ASC'),
        dbMod.getSettings(db)
      ]);
      const creators = creatorRows.map(function (r) {
        return { id: r.id, name: r.name, role: r.role, isActive: Boolean(Number(r.is_active)) };
      });

      sendJson(res, 200, {
        account: dbMod.formatAccountRow(accountRow),
        events: events,
        categories: categories,
        recentTransactions: recentTransactions,
        creators: creators,
        settings: settings
      });
      return;
    }

    if (pathname === '/api/account' && method === 'PATCH') {
      const user = await requireRole(req, res, ['ADMIN']);
      if (!user) return;
      const body = await readJsonBody(req);
      const current = await db.get('SELECT * FROM accounts LIMIT 1');
      if (!current) {
        sendError(res, 404, 'Main account not found.');
        return;
      }

      const nextName = typeof body.name === 'string' ? body.name.trim() : current.name;
      const nextDesc = typeof body.description === 'string' ? body.description.trim() : current.description;
      if (!nextName || nextName.length > 100) {
        sendError(res, 400, 'Account name must be between 1 and 100 characters.', { name: 'Enter a valid account name.' });
        return;
      }
      if (nextDesc.length > 500) {
        sendError(res, 400, 'Description must be 500 characters or fewer.', { description: 'Description is too long.' });
        return;
      }

      await db.run(
        'UPDATE accounts SET name = ?, description = ?, updated_at = ? WHERE id = ?',
        nextName,
        nextDesc,
        dbMod.nowIso(),
        current.id
      );
      await dbMod.writeAuditLog(db, user, 'ACCOUNT_UPDATED', 'ACCOUNT', current.id, 'Updated account "' + nextName + '"');
      sendJson(res, 200, { account: dbMod.formatAccountRow(await dbMod.getMainAccount(db)) });
      return;
    }

    // ─── Events ────────────────────────────────────────────────────
    if (pathname === '/api/events' && method === 'GET') {
      const user = await requireAuth(req, res);
      if (!user) return;
      const status = parsedUrl.searchParams.get('status') || '';
      sendJson(res, 200, { events: await dbMod.listEvents(db, { status: status }) });
      return;
    }

    if (pathname === '/api/events' && method === 'POST') {
      const user = await requireRole(req, res, ['ADMIN']);
      if (!user) return;
      const body = await readJsonBody(req);
      const result = core.validateEvent(body);
      if (!result.valid) {
        sendError(res, 400, 'Please fix the highlighted event fields.', result.errors);
        return;
      }

      const account = await db.get('SELECT id FROM accounts LIMIT 1');
      const id = dbMod.makeId('evt');
      const ts = dbMod.nowIso();

      try {
        await db.run(
          `INSERT INTO events (
            id, account_id, name, description, target_budget_cents, status, start_date, end_date, is_general, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
          id,
          account.id,
          result.value.name,
          result.value.description,
          result.value.targetBudgetCents,
          result.value.status,
          result.value.startDate,
          result.value.endDate,
          user.id,
          ts,
          ts
        );
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          sendError(res, 409, 'An event with this name already exists.', { name: 'Choose a unique event name.' });
          return;
        }
        throw err;
      }

      const event = await dbMod.getEventById(db, id);
      await dbMod.writeAuditLog(db, user, 'EVENT_CREATED', 'EVENT', id, 'Created event "' + event.name + '"');
      sendJson(res, 201, { event: event });
      return;
    }

    const eventMatch = /^\/api\/events\/([^/]+)$/.exec(pathname);
    if (eventMatch) {
      const eventId = decodeURIComponent(eventMatch[1]);

      if (method === 'GET') {
        const user = await requireAuth(req, res);
        if (!user) return;
        const event = await dbMod.getEventById(db, eventId);
        if (!event) {
          sendError(res, 404, 'Event not found.');
          return;
        }
        const transactions = await dbMod.queryTransactions(db, {
          eventId: eventId,
          categoryId: parsedUrl.searchParams.get('categoryId') || '',
          type: parsedUrl.searchParams.get('type') || '',
          dateFrom: parsedUrl.searchParams.get('dateFrom') || '',
          dateTo: parsedUrl.searchParams.get('dateTo') || '',
          search: parsedUrl.searchParams.get('search') || ''
        });
        sendJson(res, 200, { event: event, transactions: transactions });
        return;
      }

      if (method === 'PATCH') {
        const user = await requireRole(req, res, ['ADMIN']);
        if (!user) return;
        const existing = await db.get('SELECT * FROM events WHERE id = ?', eventId);
        if (!existing) {
          sendError(res, 404, 'Event not found.');
          return;
        }

        const body = await readJsonBody(req);
        const existingBudget = existing.target_budget_cents === null || existing.target_budget_cents === undefined
          ? ''
          : (Number(existing.target_budget_cents) / 100).toFixed(2);
        const merged = {
          name: body.name !== undefined ? body.name : existing.name,
          description: body.description !== undefined ? body.description : existing.description,
          targetBudget: body.targetBudget !== undefined ? body.targetBudget : existingBudget,
          status: body.status !== undefined ? body.status : existing.status,
          startDate: body.startDate !== undefined ? body.startDate : (existing.start_date || ''),
          endDate: body.endDate !== undefined ? body.endDate : (existing.end_date || '')
        };

        const result = core.validateEvent(merged);
        if (!result.valid) {
          sendError(res, 400, 'Please fix the highlighted event fields.', result.errors);
          return;
        }

        if (Number(existing.is_general) && result.value.status === 'CLOSED') {
          sendError(res, 400, 'The General / Unallocated event must remain active.');
          return;
        }

        try {
          await db.run(
            `UPDATE events
             SET name = ?, description = ?, target_budget_cents = ?, status = ?, start_date = ?, end_date = ?, updated_at = ?
             WHERE id = ?`,
            result.value.name,
            result.value.description,
            result.value.targetBudgetCents,
            result.value.status,
            result.value.startDate,
            result.value.endDate,
            dbMod.nowIso(),
            eventId
          );
        } catch (err) {
          if (isUniqueConstraintError(err)) {
            sendError(res, 409, 'An event with this name already exists.', { name: 'Choose a unique event name.' });
            return;
          }
          throw err;
        }

        const updated = await dbMod.getEventById(db, eventId);
        await dbMod.writeAuditLog(
          db,
          user,
          'EVENT_UPDATED',
          'EVENT',
          eventId,
          'Updated event "' + updated.name + '" (status: ' + updated.status + ')'
        );
        sendJson(res, 200, { event: updated });
        return;
      }

      if (method === 'DELETE') {
        const user = await requireRole(req, res, ['ADMIN']);
        if (!user) return;
        const existing = await dbMod.getEventById(db, eventId);
        if (!existing) {
          sendError(res, 404, 'Event not found.');
          return;
        }
        if (existing.isGeneral) {
          sendError(res, 409, 'The default General / Unallocated event cannot be deleted.');
          return;
        }
        if (existing.transactionCount > 0) {
          sendError(
            res,
            409,
            'This event has ' + existing.transactionCount + ' linked transaction(s). Close/archive it instead of deleting.'
          );
          return;
        }
        await db.run('DELETE FROM events WHERE id = ?', eventId);
        await dbMod.writeAuditLog(db, user, 'EVENT_DELETED', 'EVENT', eventId, 'Deleted empty event "' + existing.name + '"');
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    // ─── Categories ────────────────────────────────────────────────
    if (pathname === '/api/categories' && method === 'GET') {
      const user = await requireAuth(req, res);
      if (!user) return;
      const includeArchived = parsedUrl.searchParams.get('includeArchived') !== 'false';
      sendJson(res, 200, { categories: await dbMod.listCategories(db, { includeArchived: includeArchived }) });
      return;
    }

    if (pathname === '/api/categories' && method === 'POST') {
      const user = await requireAuth(req, res);
      if (!user) return;
      const settings = await dbMod.getSettings(db);
      const canCreate = user.role === 'ADMIN' || (user.role === 'CONTRIBUTOR' && settings.contributorCanCreateCategories);
      if (!canCreate) {
        sendError(res, 403, 'Only Admins can create new categories right now.');
        return;
      }

      const body = await readJsonBody(req);
      const result = core.validateCategory(body);
      if (!result.valid) {
        sendError(res, 400, 'Please fix the highlighted category fields.', result.errors);
        return;
      }

      const duplicate = await db.get('SELECT id FROM categories WHERE LOWER(name) = LOWER(?)', result.value.name);
      if (duplicate) {
        sendError(res, 409, 'A category with that name already exists.', { name: 'Category name must be unique.' });
        return;
      }

      const id = dbMod.makeId('cat');
      const ts = dbMod.nowIso();
      await db.run(
        `INSERT INTO categories (id, name, type, color, is_active, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
        id,
        result.value.name,
        result.value.type,
        result.value.color,
        user.id,
        ts,
        ts
      );

      const category = await dbMod.getCategoryById(db, id);
      await dbMod.writeAuditLog(db, user, 'CATEGORY_CREATED', 'CATEGORY', id, 'Created category "' + category.name + '" (' + category.type + ')');
      sendJson(res, 201, { category: category });
      return;
    }

    const categoryMatch = /^\/api\/categories\/([^/]+)$/.exec(pathname);
    if (categoryMatch) {
      const categoryId = decodeURIComponent(categoryMatch[1]);

      if (method === 'PATCH') {
        const user = await requireRole(req, res, ['ADMIN']);
        if (!user) return;
        const existing = await db.get('SELECT * FROM categories WHERE id = ?', categoryId);
        if (!existing) {
          sendError(res, 404, 'Category not found.');
          return;
        }

        const body = await readJsonBody(req);
        const merged = {
          name: body.name !== undefined ? body.name : existing.name,
          type: body.type !== undefined ? body.type : existing.type,
          color: body.color !== undefined ? body.color : existing.color
        };
        const result = core.validateCategory(merged);
        if (!result.valid) {
          sendError(res, 400, 'Please fix the highlighted category fields.', result.errors);
          return;
        }

        const duplicate = await db.get(
          'SELECT id FROM categories WHERE LOWER(name) = LOWER(?) AND id <> ?',
          result.value.name,
          categoryId
        );
        if (duplicate) {
          sendError(res, 409, 'Another category with that name already exists.', { name: 'Category name must be unique.' });
          return;
        }

        const nextIsActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : Number(existing.is_active);
        await db.run(
          `UPDATE categories
           SET name = ?, type = ?, color = ?, is_active = ?, updated_at = ?
           WHERE id = ?`,
          result.value.name,
          result.value.type,
          result.value.color,
          nextIsActive,
          dbMod.nowIso(),
          categoryId
        );

        const updated = await dbMod.getCategoryById(db, categoryId);
        const action = nextIsActive !== Number(existing.is_active)
          ? (nextIsActive ? 'CATEGORY_REACTIVATED' : 'CATEGORY_ARCHIVED')
          : 'CATEGORY_UPDATED';
        await dbMod.writeAuditLog(
          db,
          user,
          action,
          'CATEGORY',
          categoryId,
          (nextIsActive ? 'Updated' : 'Archived') + ' category "' + updated.name + '"'
        );
        sendJson(res, 200, { category: updated });
        return;
      }

      if (method === 'DELETE') {
        const user = await requireRole(req, res, ['ADMIN']);
        if (!user) return;
        const existing = await dbMod.getCategoryById(db, categoryId);
        if (!existing) {
          sendError(res, 404, 'Category not found.');
          return;
        }
        if (existing.usageCount > 0) {
          sendError(
            res,
            409,
            'Cannot delete "' + existing.name + '" because it is used by ' + existing.usageCount + ' transaction(s). Archive it instead.'
          );
          return;
        }
        await db.run('DELETE FROM categories WHERE id = ?', categoryId);
        await dbMod.writeAuditLog(db, user, 'CATEGORY_DELETED', 'CATEGORY', categoryId, 'Deleted unused category "' + existing.name + '"');
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    // ─── Transactions ──────────────────────────────────────────────
    if (pathname === '/api/transactions' && method === 'GET') {
      const user = await requireAuth(req, res);
      if (!user) return;
      const limitParam = parsedUrl.searchParams.get('limit');
      const limit = limitParam ? Number(limitParam) : undefined;
      const transactions = await dbMod.queryTransactions(db, {
        eventId: parsedUrl.searchParams.get('eventId') || '',
        categoryId: parsedUrl.searchParams.get('categoryId') || '',
        type: parsedUrl.searchParams.get('type') || '',
        createdBy: parsedUrl.searchParams.get('createdBy') || '',
        dateFrom: parsedUrl.searchParams.get('dateFrom') || '',
        dateTo: parsedUrl.searchParams.get('dateTo') || '',
        search: parsedUrl.searchParams.get('search') || '',
        limit: Number.isInteger(limit) && limit > 0 ? limit : undefined
      });
      sendJson(res, 200, { transactions: transactions });
      return;
    }

    if (pathname === '/api/transactions' && method === 'POST') {
      const user = await requireRole(req, res, ['ADMIN', 'CONTRIBUTOR']);
      if (!user) return;
      const body = await readJsonBody(req);
      const result = core.validateLedgerTransaction(body);
      if (!result.valid) {
        sendError(res, 400, 'Please fix the highlighted transaction fields.', result.errors);
        return;
      }

      const event = await db.get('SELECT id, account_id, name, status FROM events WHERE id = ?', result.value.eventId);
      if (!event) {
        sendError(res, 400, 'Selected event does not exist.', { eventId: 'Choose a valid event.' });
        return;
      }
      if (event.status === 'CLOSED' && user.role !== 'ADMIN') {
        sendError(res, 403, 'This event is closed. Only Admins can add transactions to closed events.');
        return;
      }

      const category = await db.get('SELECT id, name, type, is_active FROM categories WHERE id = ?', result.value.categoryId);
      if (!category) {
        sendError(res, 400, 'Selected category does not exist.', { categoryId: 'Choose a valid category.' });
        return;
      }
      if (!Number(category.is_active)) {
        sendError(res, 400, 'Cannot use an archived category for a new transaction.', { categoryId: 'Choose an active category.' });
        return;
      }
      if (!categoryMatchesTxType(category.type, result.value.type)) {
        sendError(res, 400, 'Category type does not match transaction type.', {
          categoryId: 'Choose a category allowed for ' + result.value.type + ' transactions.'
        });
        return;
      }

      const id = dbMod.makeId('tx');
      const ts = dbMod.nowIso();
      await db.run(
        `INSERT INTO transactions (
          id, account_id, event_id, category_id, type, amount_cents, details, date, reference_note, created_by, updated_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        event.account_id,
        event.id,
        category.id,
        result.value.type,
        result.value.amountCents,
        result.value.details,
        result.value.date,
        result.value.referenceNote,
        user.id,
        user.id,
        ts,
        ts
      );

      const created = await dbMod.getTransactionById(db, id);
      await dbMod.writeAuditLog(
        db,
        user,
        'TRANSACTION_CREATED',
        'TRANSACTION',
        id,
        created.type + ' ' + dbMod.formatMoney(created.amountCents) + ' under "' + event.name + '" (' + category.name + ')'
      );
      sendJson(res, 201, {
        transaction: created,
        account: dbMod.formatAccountRow(await dbMod.getMainAccount(db)),
        event: await dbMod.getEventById(db, event.id)
      });
      return;
    }

    const txMatch = /^\/api\/transactions\/([^/]+)$/.exec(pathname);
    if (txMatch) {
      const txId = decodeURIComponent(txMatch[1]);

      if (method === 'GET') {
        const user = await requireAuth(req, res);
        if (!user) return;
        const tx = await dbMod.getTransactionById(db, txId);
        if (!tx) {
          sendError(res, 404, 'Transaction not found.');
          return;
        }
        sendJson(res, 200, { transaction: tx });
        return;
      }

      if (method === 'PATCH') {
        const user = await requireRole(req, res, ['ADMIN']);
        if (!user) return;
        const existing = await db.get('SELECT * FROM transactions WHERE id = ?', txId);
        if (!existing) {
          sendError(res, 404, 'Transaction not found.');
          return;
        }

        const body = await readJsonBody(req);
        const merged = {
          type: body.type !== undefined ? body.type : existing.type,
          eventId: body.eventId !== undefined ? body.eventId : existing.event_id,
          categoryId: body.categoryId !== undefined ? body.categoryId : existing.category_id,
          amount: body.amount !== undefined ? body.amount : (Number(existing.amount_cents) / 100).toFixed(2),
          details: body.details !== undefined ? body.details : existing.details,
          date: body.date !== undefined ? body.date : existing.date,
          referenceNote: body.referenceNote !== undefined ? body.referenceNote : existing.reference_note
        };

        const result = core.validateLedgerTransaction(merged);
        if (!result.valid) {
          sendError(res, 400, 'Please fix the highlighted transaction fields.', result.errors);
          return;
        }

        const event = await db.get('SELECT id, account_id, name FROM events WHERE id = ?', result.value.eventId);
        if (!event) {
          sendError(res, 400, 'Selected event does not exist.', { eventId: 'Choose a valid event.' });
          return;
        }

        const category = await db.get('SELECT id, name, type, is_active FROM categories WHERE id = ?', result.value.categoryId);
        if (!category) {
          sendError(res, 400, 'Selected category does not exist.', { categoryId: 'Choose a valid category.' });
          return;
        }
        if (!Number(category.is_active) && category.id !== existing.category_id) {
          sendError(res, 400, 'Cannot reassign to an archived category.', { categoryId: 'Choose an active category.' });
          return;
        }
        if (!categoryMatchesTxType(category.type, result.value.type)) {
          sendError(res, 400, 'Category type does not match transaction type.', {
            categoryId: 'Choose a category allowed for ' + result.value.type + ' transactions.'
          });
          return;
        }

        await db.run(
          `UPDATE transactions
           SET account_id = ?, event_id = ?, category_id = ?, type = ?, amount_cents = ?, details = ?, date = ?, reference_note = ?, updated_by = ?, updated_at = ?
           WHERE id = ?`,
          event.account_id,
          event.id,
          category.id,
          result.value.type,
          result.value.amountCents,
          result.value.details,
          result.value.date,
          result.value.referenceNote,
          user.id,
          dbMod.nowIso(),
          txId
        );

        const updated = await dbMod.getTransactionById(db, txId);
        await dbMod.writeAuditLog(
          db,
          user,
          'TRANSACTION_UPDATED',
          'TRANSACTION',
          txId,
          'Updated ' + updated.type + ' ' + dbMod.formatMoney(updated.amountCents) + ' under "' + event.name + '" (was ' + dbMod.formatMoney(existing.amount_cents) + ')'
        );
        sendJson(res, 200, {
          transaction: updated,
          account: dbMod.formatAccountRow(await dbMod.getMainAccount(db)),
          event: await dbMod.getEventById(db, event.id)
        });
        return;
      }

      if (method === 'DELETE') {
        const user = await requireRole(req, res, ['ADMIN']);
        if (!user) return;
        const existing = await dbMod.getTransactionById(db, txId);
        if (!existing) {
          sendError(res, 404, 'Transaction not found.');
          return;
        }

        await db.run('DELETE FROM transactions WHERE id = ?', txId);
        await dbMod.writeAuditLog(
          db,
          user,
          'TRANSACTION_DELETED',
          'TRANSACTION',
          txId,
          'Deleted ' + existing.type + ' ' + dbMod.formatMoney(existing.amountCents) + ' from "' + existing.eventName + '" (' + existing.categoryName + ')'
        );
        sendJson(res, 200, {
          ok: true,
          account: dbMod.formatAccountRow(await dbMod.getMainAccount(db)),
          event: await dbMod.getEventById(db, existing.eventId)
        });
        return;
      }
    }

    // ─── Users & Roles (Admin) ─────────────────────────────────────
    if (pathname === '/api/users' && method === 'GET') {
      const user = await requireRole(req, res, ['ADMIN']);
      if (!user) return;
      const rows = await db.all(
        'SELECT id, name, email, role, is_active, created_at, updated_at FROM users ORDER BY LOWER(name) ASC'
      );
      sendJson(res, 200, { users: rows.map(dbMod.formatUserRow) });
      return;
    }

    if (pathname === '/api/users' && method === 'POST') {
      const admin = await requireRole(req, res, ['ADMIN']);
      if (!admin) return;
      const body = await readJsonBody(req);
      const check = auth.validateUserCredentials(body, { requireName: true, requirePassword: true });
      const role = typeof body.role === 'string' ? body.role.trim().toUpperCase() : 'CONTRIBUTOR';
      const errors = Object.assign({}, check.errors || {});
      if (!auth.VALID_ROLES.has(role)) {
        errors.role = 'Role must be ADMIN, CONTRIBUTOR, or VIEWER.';
      }
      if (Object.keys(errors).length > 0) {
        sendError(res, 400, 'Please fix the highlighted user fields.', errors);
        return;
      }

      const id = dbMod.makeId('usr');
      const ts = dbMod.nowIso();
      try {
        await db.run(
          `INSERT INTO users (id, name, email, password_hash, role, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
          id,
          check.value.name,
          check.value.email,
          auth.hashPassword(check.value.password),
          role,
          ts,
          ts
        );
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          sendError(res, 409, 'A user with this email already exists.', { email: 'Email is already registered.' });
          return;
        }
        throw err;
      }

      const created = dbMod.formatUserRow(await db.get('SELECT * FROM users WHERE id = ?', id));
      await dbMod.writeAuditLog(db, admin, 'USER_CREATED', 'USER', id, 'Added user "' + created.name + '" as ' + created.role);
      sendJson(res, 201, { user: created });
      return;
    }

    const userMatch = /^\/api\/users\/([^/]+)$/.exec(pathname);
    if (userMatch && method === 'PATCH') {
      const admin = await requireRole(req, res, ['ADMIN']);
      if (!admin) return;
      const targetId = decodeURIComponent(userMatch[1]);
      const existing = await db.get('SELECT * FROM users WHERE id = ?', targetId);
      if (!existing) {
        sendError(res, 404, 'User not found.');
        return;
      }

      const body = await readJsonBody(req);
      const nextRole = body.role !== undefined ? String(body.role).trim().toUpperCase() : existing.role;
      const nextActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : Number(existing.is_active);

      if (!auth.VALID_ROLES.has(nextRole)) {
        sendError(res, 400, 'Invalid role.', { role: 'Choose ADMIN, CONTRIBUTOR, or VIEWER.' });
        return;
      }

      const losingAdmin = existing.role === 'ADMIN' && Number(existing.is_active) === 1 && (nextRole !== 'ADMIN' || nextActive === 0);
      if (losingAdmin && (await countActiveAdmins(db)) <= 1) {
        sendError(res, 409, 'Cannot demote or deactivate the last active Admin account.');
        return;
      }

      await db.run(
        'UPDATE users SET role = ?, is_active = ?, updated_at = ? WHERE id = ?',
        nextRole,
        nextActive,
        dbMod.nowIso(),
        targetId
      );

      if (nextActive === 0) {
        await auth.deleteUserSessions(db, targetId);
      }

      const updated = dbMod.formatUserRow(await db.get('SELECT * FROM users WHERE id = ?', targetId));
      await dbMod.writeAuditLog(
        db,
        admin,
        'USER_UPDATED',
        'USER',
        targetId,
        'Updated user "' + updated.name + '" (role: ' + updated.role + ', active: ' + (updated.isActive ? 'yes' : 'no') + ')'
      );
      sendJson(res, 200, { user: updated });
      return;
    }

    const resetPwMatch = /^\/api\/users\/([^/]+)\/reset-password$/.exec(pathname);
    if (resetPwMatch && method === 'POST') {
      const admin = await requireRole(req, res, ['ADMIN']);
      if (!admin) return;
      const targetId = decodeURIComponent(resetPwMatch[1]);
      const existing = await db.get('SELECT id, name, email FROM users WHERE id = ?', targetId);
      if (!existing) {
        sendError(res, 404, 'User not found.');
        return;
      }

      const body = await readJsonBody(req);
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
      if (newPassword.length < auth.MIN_PASSWORD_LENGTH) {
        sendError(res, 400, 'Password must be at least ' + auth.MIN_PASSWORD_LENGTH + ' characters.', {
          newPassword: 'Minimum ' + auth.MIN_PASSWORD_LENGTH + ' characters.'
        });
        return;
      }

      await db.run(
        'UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?',
        auth.hashPassword(newPassword),
        dbMod.nowIso(),
        targetId
      );
      await auth.deleteUserSessions(db, targetId);
      await dbMod.writeAuditLog(
        db,
        admin,
        'USER_PASSWORD_RESET',
        'USER',
        targetId,
        'Reset password for user "' + existing.name + '"'
      );
      sendJson(res, 200, { ok: true });
      return;
    }
    
    // ─── Settings (Admin) ──────────────────────────────────────────
    if (pathname === '/api/settings' && method === 'PATCH') {
      const admin = await requireRole(req, res, ['ADMIN']);
      if (!admin) return;
      const body = await readJsonBody(req);
      if (typeof body.contributorCanCreateCategories === 'boolean') {
        await dbMod.setSetting(
          db,
          'contributor_can_create_categories',
          body.contributorCanCreateCategories ? 'true' : 'false',
          admin.id
        );
        await dbMod.writeAuditLog(
          db,
          admin,
          'SETTING_UPDATED',
          'SETTING',
          'contributor_can_create_categories',
          'Set "Contributors can create categories" to ' + (body.contributorCanCreateCategories ? 'ON' : 'OFF')
        );
      }
      sendJson(res, 200, { settings: await dbMod.getSettings(db) });
      return;
    }

    // ─── Audit Log (Admin) ─────────────────────────────────────────
    if (pathname === '/api/audit-logs' && method === 'GET') {
      const admin = await requireRole(req, res, ['ADMIN']);
      if (!admin) return;
      const entityType = parsedUrl.searchParams.get('entityType') || '';
      const limit = Math.min(Math.max(Number(parsedUrl.searchParams.get('limit')) || 100, 1), 500);
      const rows = entityType
        ? await db.all('SELECT * FROM audit_logs WHERE entity_type = ? ORDER BY created_at DESC LIMIT ?', entityType, limit)
        : await db.all('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?', limit);
      sendJson(res, 200, {
        logs: rows.map(function (r) {
          return {
            id: r.id,
            actorId: r.actor_id,
            actorName: r.actor_name,
            actorRole: r.actor_role,
            action: r.action,
            entityType: r.entity_type,
            entityId: r.entity_id,
            summary: r.summary,
            createdAt: r.created_at
          };
        })
      });
      return;
    }

    // ─── CSV Exports (Admin) ───────────────────────────────────────
    if (pathname === '/api/exports/csv' && method === 'GET') {
      const admin = await requireRole(req, res, ['ADMIN']);
      if (!admin) return;
      const eventId = parsedUrl.searchParams.get('eventId') || '';
      let filename = 'mdys-financial-account.csv';
      let label = 'Main Account';

      if (eventId) {
        const event = await dbMod.getEventById(db, eventId);
        if (!event) {
          sendError(res, 404, 'Event not found.');
          return;
        }
        const slug = event.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'event';
        filename = 'mdys-event-' + slug + '.csv';
        label = 'Event "' + event.name + '"';
      }

      const transactions = await dbMod.queryTransactions(db, {
        eventId: eventId || undefined,
        categoryId: parsedUrl.searchParams.get('categoryId') || undefined,
        type: parsedUrl.searchParams.get('type') || undefined,
        dateFrom: parsedUrl.searchParams.get('dateFrom') || undefined,
        dateTo: parsedUrl.searchParams.get('dateTo') || undefined,
        search: parsedUrl.searchParams.get('search') || undefined
      });
      const csv = core.buildTransactionsCsv(transactions);
      await dbMod.writeAuditLog(
        db,
        admin,
        'CSV_EXPORTED',
        eventId ? 'EVENT' : 'ACCOUNT',
        eventId || 'acc_mdys_main',
        'Exported CSV for ' + label + ' (' + transactions.length + ' rows)'
      );
      sendCsv(res, filename, csv);
      return;
    }

    // ─── Optional Legacy localStorage Import (Admin) ───────────────
    if (pathname === '/api/import/legacy' && method === 'POST') {
      const admin = await requireRole(req, res, ['ADMIN']);
      if (!admin) return;
      const body = await readJsonBody(req);
      const items = Array.isArray(body.transactions) ? body.transactions : [];
      if (items.length === 0) {
        sendError(res, 400, 'No legacy transactions provided.');
        return;
      }

      const generalEvent = await db.get('SELECT id, account_id FROM events WHERE is_general = 1 LIMIT 1');
      if (!generalEvent) {
        sendError(res, 500, 'General event is missing.');
        return;
      }

      let imported = 0;
      let skipped = 0;
      const ts = dbMod.nowIso();

      await db.withTransaction(async function (tx) {
        for (let i = 0; i < items.length; i += 1) {
          const normalized = core.normalizeStoredTransaction(items[i]);
          if (!normalized) {
            skipped += 1;
            continue;
          }
          const txType = normalized.type === 'income' ? 'DEPOSIT' : 'EXPENSE';
          let cat = await tx.get('SELECT id FROM categories WHERE LOWER(name) = LOWER(?)', normalized.category);
          if (!cat) {
            const catId = dbMod.makeId('cat');
            const color = txType === 'DEPOSIT' ? '#047857' : '#be123c';
            await tx.run(
              `INSERT INTO categories (id, name, type, color, is_active, created_by, created_at, updated_at)
               VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
              catId,
              normalized.category,
              txType,
              color,
              admin.id,
              ts,
              ts
            );
            cat = { id: catId };
          }
          const details = normalized.description || ('Imported ' + normalized.category + ' entry');
          const amountCents = core.amountToCents(normalized.amount);
          await tx.run(
            `INSERT INTO transactions (
              id, account_id, event_id, category_id, type, amount_cents, details, date, reference_note, created_by, updated_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            dbMod.makeId('tx'),
            generalEvent.account_id,
            generalEvent.id,
            cat.id,
            txType,
            amountCents,
            details,
            normalized.date,
            'Imported from legacy localStorage',
            admin.id,
            admin.id,
            ts,
            ts
          );
          imported += 1;
        }
      });

      await dbMod.writeAuditLog(
        db,
        admin,
        'LEGACY_IMPORT',
        'ACCOUNT',
        generalEvent.account_id,
        'Imported ' + imported + ' legacy transaction(s) into General / Unallocated'
      );
      sendJson(res, 200, { imported: imported, skipped: skipped });
      return;
    }

    sendError(res, 404, 'API endpoint not found.');
  }

  function handleStatic(req, res, parsedUrl) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendError(res, 405, 'Method not allowed.');
      return;
    }

    const entry = STATIC_FILES.get(parsedUrl.pathname);
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const fullPath = path.join(staticRoot, entry.file);
    fs.readFile(fullPath, function (err, content) {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Failed to load asset');
        return;
      }
      res.writeHead(200, {
        'Content-Type': entry.type,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': content.length
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(content);
      }
    });
  }

  const server = http.createServer(function (req, res) {
    const parsedUrl = new URL(req.url || '/', 'http://' + (getRequestHost(req) || 'localhost'));
    if (parsedUrl.pathname.startsWith('/api/')) {
      handleApi(req, res, parsedUrl).catch(function (err) {
        if (err && err.message === 'PAYLOAD_TOO_LARGE') {
          sendError(res, 413, 'Request body is too large.');
        } else if (err && err.message === 'INVALID_JSON') {
          sendError(res, 400, 'Invalid JSON request body.');
        } else {
          console.error('[MDYS Ledger Server Error]', err);
          sendError(res, 500, 'An unexpected server error occurred.');
        }
      });
    } else {
      handleStatic(req, res, parsedUrl);
    }
  });

  server.on('close', function () {
    if (ownsDb && db && typeof db.close === 'function') {
      Promise.resolve(db.close()).catch(function () {
        // ignore close error
      });
    }
  });

  return { server: server, db: db };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || (process.env.PORT || process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
  createAppServer()
    .then(function (app) {
      app.server.listen(port, host, function () {
        console.log('MDYS Financial Account (' + app.db.engine + ') running at http://' + host + ':' + port);
      });
    })
    .catch(function (err) {
      console.error('Failed to start MDYS Financial Account server:', err);
      process.exit(1);
    });
}

module.exports = { createAppServer };
