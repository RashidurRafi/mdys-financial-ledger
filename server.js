'use strict';

const http = require('node:http');
const { URL } = require('node:url');

const dbMod = require('./db.js');
const auth = require('./auth.js');
const { sendError, getRequestHost } = require('./src/server/http.js');
const { handleStatic } = require('./src/server/static.js');
const { createApiHandler } = require('./src/server/router.js');

async function maybeSeedEnvAdmin(db) {
  const email = process.env.MDYS_ADMIN_EMAIL;
  const password = process.env.MDYS_ADMIN_PASSWORD;
  const name = process.env.MDYS_ADMIN_NAME || 'MDYS Admin';
  if (!email || !password) return;

  const row = await db.get('SELECT COUNT(*) AS count FROM users');
  if (Number(row.count) > 0) return;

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

  await maybeSeedEnvAdmin(db);

  const handleApi = createApiHandler(db);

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
