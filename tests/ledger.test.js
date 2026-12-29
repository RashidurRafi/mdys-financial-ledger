'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/shared/finance.js');
const dbMod = require('../db.js');
const auth = require('../auth.js');
const { createAppServer } = require('../server.js');

async function startTestServer() {
  const db = await dbMod.openDatabase({ dbPath: ':memory:' });
  const { server } = await createAppServer({ db });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = 'http://127.0.0.1:' + address.port;

  async function req(method, path, options) {
    const opts = options || {};
    const headers = {};
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(baseUrl + path, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json')
      ? await res.json()
      : await res.text();
    const rawCookie = res.headers.get('set-cookie');
    const cookie = rawCookie ? rawCookie.split(';')[0] : '';
    return { status: res.status, data, cookie, headers: res.headers };
  }

  return {
    db,
    server,
    req,
    close: () => new Promise((resolve) => server.close(async () => {
      await db.close();
      resolve();
    }))
  };
}

test('full ledger flow: setup, RBAC, single-source-of-truth balances, categories, CSV, audit log', async () => {
  const app = await startTestServer();
  try {
    // 0. Health check works unauthenticated
    const health = await app.req('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');
    assert.equal(health.data.database, 'sqlite');

    // 1. Unauthenticated requests blocked
    const status0 = await app.req('GET', '/api/auth/status');
    assert.equal(status0.status, 200);
    assert.equal(status0.data.needsSetup, true);
    assert.equal(status0.data.authenticated, false);

    const blockedDash = await app.req('GET', '/api/dashboard');
    assert.equal(blockedDash.status, 401);

    // 2. First-run Admin setup & lockout of second setup attempt
    const setupRes = await app.req('POST', '/api/auth/setup', {
      body: { name: 'Alice Admin', email: 'alice@mdys.org', password: 'password123' }
    });
    assert.equal(setupRes.status, 201);
    assert.equal(setupRes.data.user.role, 'ADMIN');
    const adminCookie = setupRes.cookie;
    assert.ok(adminCookie.startsWith('mdys_session='));

    const secondSetup = await app.req('POST', '/api/auth/setup', {
      body: { name: 'Evil', email: 'evil@mdys.org', password: 'password123' }
    });
    assert.equal(secondSetup.status, 403);

    // Verify seeded main account & General / Unallocated event
    const dash0 = await app.req('GET', '/api/dashboard', { cookie: adminCookie });
    assert.equal(dash0.status, 200);
    assert.equal(dash0.data.account.name, 'MDYS Financial Account');
    assert.ok(dash0.data.events.some((e) => e.name === 'General / Unallocated' && e.isGeneral));
    assert.ok(dash0.data.categories.length >= 5);

    const generalEvent = dash0.data.events.find((e) => e.isGeneral);
    const depositCat = dash0.data.categories.find((c) => c.type === 'DEPOSIT');
    const expenseCat = dash0.data.categories.find((c) => c.type === 'EXPENSE');

    // 3. Create Contributor and Viewer users
    const contribCreate = await app.req('POST', '/api/users', {
      cookie: adminCookie,
      body: { name: 'Bob Contrib', email: 'bob@mdys.org', password: 'password123', role: 'CONTRIBUTOR' }
    });
    assert.equal(contribCreate.status, 201);

    const viewerCreate = await app.req('POST', '/api/users', {
      cookie: adminCookie,
      body: { name: 'Cara Viewer', email: 'cara@mdys.org', password: 'password123', role: 'VIEWER' }
    });
    assert.equal(viewerCreate.status, 201);

    const contribLogin = await app.req('POST', '/api/auth/login', {
      body: { email: 'bob@mdys.org', password: 'password123' }
    });
    assert.equal(contribLogin.status, 200);
    const contribCookie = contribLogin.cookie;

    const viewerLogin = await app.req('POST', '/api/auth/login', {
      body: { email: 'cara@mdys.org', password: 'password123' }
    });
    assert.equal(viewerLogin.status, 200);
    const viewerCookie = viewerLogin.cookie;

    // Last active admin protection
    const demoteLastAdmin = await app.req('PATCH', '/api/users/' + setupRes.data.user.id, {
      cookie: adminCookie,
      body: { role: 'CONTRIBUTOR' }
    });
    assert.equal(demoteLastAdmin.status, 409);

    // 4. Create Event with target budget
    const evtCreate = await app.req('POST', '/api/events', {
      cookie: adminCookie,
      body: {
        name: 'Summer Workshop',
        description: 'Annual youth workshop',
        targetBudget: '500.00',
        status: 'ACTIVE',
        startDate: '2026-07-10',
        endDate: '2026-07-12'
      }
    });
    assert.equal(evtCreate.status, 201);
    const workshopId = evtCreate.data.event.id;
    assert.equal(evtCreate.data.event.targetBudgetCents, 50000);

    // Duplicate event name rejected (case-insensitive)
    const dupEvt = await app.req('POST', '/api/events', {
      cookie: adminCookie,
      body: { name: 'summer workshop' }
    });
    assert.equal(dupEvt.status, 409);

    // Contributor cannot create events or categories by default
    assert.equal(
      (await app.req('POST', '/api/events', { cookie: contribCookie, body: { name: 'Rogue Event' } })).status,
      403
    );
    assert.equal(
      (await app.req('POST', '/api/categories', { cookie: contribCookie, body: { name: 'Snacks', type: 'EXPENSE' } })).status,
      403
    );

    // Admin enables Contributor category creation -> now succeeds
    await app.req('PATCH', '/api/settings', {
      cookie: adminCookie,
      body: { contributorCanCreateCategories: true }
    });
    const contribCat = await app.req('POST', '/api/categories', {
      cookie: contribCookie,
      body: { name: 'Sound Rental', type: 'EXPENSE' }
    });
    assert.equal(contribCat.status, 201);

    // Case-insensitive duplicate category rejected
    const dupCat = await app.req('POST', '/api/categories', {
      cookie: adminCookie,
      body: { name: 'sound rental', type: 'EXPENSE' }
    });
    assert.equal(dupCat.status, 409);

    // 5. Transactions & single-source-of-truth SQL rollup verification
    // Reject negative amount and empty details
    assert.equal(
      (await app.req('POST', '/api/transactions', {
        cookie: contribCookie,
        body: {
          type: 'EXPENSE',
          eventId: workshopId,
          categoryId: expenseCat.id,
          amount: '-20',
          details: 'Invalid negative',
          date: '2026-07-10'
        }
      })).status,
      400
    );
    assert.equal(
      (await app.req('POST', '/api/transactions', {
        cookie: contribCookie,
        body: {
          type: 'EXPENSE',
          eventId: workshopId,
          categoryId: expenseCat.id,
          amount: '20',
          details: '   ',
          date: '2026-07-10'
        }
      })).status,
      400
    );

    // Viewer cannot add transactions
    assert.equal(
      (await app.req('POST', '/api/transactions', {
        cookie: viewerCookie,
        body: {
          type: 'DEPOSIT',
          eventId: generalEvent.id,
          categoryId: depositCat.id,
          amount: '100',
          details: 'Should be blocked',
          date: '2026-07-01'
        }
      })).status,
      403
    );

    // Add valid Deposit (General) and Expense (Workshop) as Contributor
    const tx1 = await app.req('POST', '/api/transactions', {
      cookie: contribCookie,
      body: {
        type: 'DEPOSIT',
        eventId: generalEvent.id,
        categoryId: depositCat.id,
        amount: '1000.00',
        details: 'Community sponsorship grant',
        date: '2026-07-01',
        referenceNote: 'SLIP-001'
      }
    });
    assert.equal(tx1.status, 201);

    const tx2 = await app.req('POST', '/api/transactions', {
      cookie: contribCookie,
      body: {
        type: 'EXPENSE',
        eventId: workshopId,
        categoryId: contribCat.data.category.id,
        amount: '225.50',
        details: '=SUM(A1:A5) speaker package rental',
        date: '2026-07-10'
      }
    });
    assert.equal(tx2.status, 201);

    // Contributor cannot edit or delete transactions, export CSV, or view audit logs
    assert.equal(
      (await app.req('PATCH', '/api/transactions/' + tx2.data.transaction.id, {
        cookie: contribCookie,
        body: { amount: '10.00' }
      })).status,
      403
    );
    assert.equal(
      (await app.req('DELETE', '/api/transactions/' + tx2.data.transaction.id, { cookie: contribCookie })).status,
      403
    );
    assert.equal((await app.req('GET', '/api/exports/csv', { cookie: contribCookie })).status, 403);
    assert.equal((await app.req('GET', '/api/audit-logs', { cookie: contribCookie })).status, 403);

    // Check computed balances from SQL views
    const dashAfter = await app.req('GET', '/api/dashboard', { cookie: adminCookie });
    assert.equal(dashAfter.data.account.totalDepositsCents, 100000);
    assert.equal(dashAfter.data.account.totalExpensesCents, 22550);
    assert.equal(dashAfter.data.account.netBalanceCents, 77450);

    const evtDetail = await app.req('GET', '/api/events/' + workshopId, { cookie: adminCookie });
    assert.equal(evtDetail.data.event.totalExpensesCents, 22550);
    assert.equal(evtDetail.data.event.budgetRemainingCents, 27450);
    assert.equal(evtDetail.data.transactions.length, 1);

    // 6. Category archival protection: cannot delete used category, CAN archive without breaking history
    assert.equal(
      (await app.req('DELETE', '/api/categories/' + contribCat.data.category.id, { cookie: adminCookie })).status,
      409
    );
    const archivedCat = await app.req('PATCH', '/api/categories/' + contribCat.data.category.id, {
      cookie: adminCookie,
      body: { isActive: false }
    });
    assert.equal(archivedCat.status, 200);
    assert.equal(archivedCat.data.category.isActive, false);

    // Historical transaction still displays archived category name
    const histTx = await app.req('GET', '/api/transactions/' + tx2.data.transaction.id, { cookie: adminCookie });
    assert.equal(histTx.data.transaction.categoryName, 'Sound Rental');
    assert.equal(histTx.data.transaction.categoryIsActive, false);

    // New transaction blocked from using archived category
    assert.equal(
      (await app.req('POST', '/api/transactions', {
        cookie: adminCookie,
        body: {
          type: 'EXPENSE',
          eventId: workshopId,
          categoryId: contribCat.data.category.id,
          amount: '15.00',
          details: 'Should fail archived cat',
          date: '2026-07-11'
        }
      })).status,
      400
    );

    // Cannot delete event with transactions
    assert.equal(
      (await app.req('DELETE', '/api/events/' + workshopId, { cookie: adminCookie })).status,
      409
    );

    // 7. CSV export escapes formula injection
    const csvRes = await app.req('GET', '/api/exports/csv?eventId=' + workshopId, { cookie: adminCookie });
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.data.includes("'=SUM(A1:A5) speaker package rental"));

    // 8. Admin edits tx2 -> balances recalculate immediately
    const edited = await app.req('PATCH', '/api/transactions/' + tx2.data.transaction.id, {
      cookie: adminCookie,
      body: { amount: '300.00' }
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.account.totalExpensesCents, 30000);
    assert.equal(edited.data.account.netBalanceCents, 70000);
    assert.equal(edited.data.event.budgetRemainingCents, 20000);

    // 9. Closed event blocks Contributor writes
    await app.req('PATCH', '/api/events/' + workshopId, {
      cookie: adminCookie,
      body: { status: 'CLOSED' }
    });
    assert.equal(
      (await app.req('POST', '/api/transactions', {
        cookie: contribCookie,
        body: {
          type: 'EXPENSE',
          eventId: workshopId,
          categoryId: expenseCat.id,
          amount: '10',
          details: 'Late receipt',
          date: '2026-07-12'
        }
      })).status,
      403
    );

    // 10. Legacy import works
    const importRes = await app.req('POST', '/api/import/legacy', {
      cookie: adminCookie,
      body: {
        transactions: [
          { id: 'old1', type: 'income', date: '2026-06-01', amount: 50, category: 'Legacy Gift', description: 'Old gift' }
        ]
      }
    });
    assert.equal(importRes.status, 200);
    assert.equal(importRes.data.imported, 1);

    // 11. Admin deletes tx2 -> net recalculates
    const delRes = await app.req('DELETE', '/api/transactions/' + tx2.data.transaction.id, { cookie: adminCookie });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.account.totalDepositsCents, 105000);
    assert.equal(delRes.data.account.totalExpensesCents, 0);
    assert.equal(delRes.data.account.netBalanceCents, 105000);

    // 12. Audit log contains entries
    const auditRes = await app.req('GET', '/api/audit-logs', { cookie: adminCookie });
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.data.logs.some((l) => l.action === 'TRANSACTION_CREATED'));
    assert.ok(auditRes.data.logs.some((l) => l.action === 'TRANSACTION_UPDATED'));
    assert.ok(auditRes.data.logs.some((l) => l.action === 'TRANSACTION_DELETED'));
    assert.ok(auditRes.data.logs.some((l) => l.action === 'CSV_EXPORTED'));
    assert.ok(auditRes.data.logs.some((l) => l.action === 'LEGACY_IMPORT'));
  } finally {
    await app.close();
  }
});

test('escapeCsvCell neutralizes spreadsheet formula prefixes', () => {
  assert.equal(core.escapeCsvCell('=1+1'), "'=1+1");
  assert.equal(core.escapeCsvCell('+cmd'), "'+cmd");
  assert.equal(core.escapeCsvCell('hello, "world"'), '"hello, ""world"""');
});

test('toPgPlaceholders converts positional ? safely and ignores quoted literals', () => {
  assert.equal(
    dbMod.toPgPlaceholders("SELECT * FROM users WHERE email = ? AND note = 'why?' AND role = ?"),
    "SELECT * FROM users WHERE email = $1 AND note = 'why?' AND role = $2"
  );
  assert.equal(
    dbMod.toPgPlaceholders("SELECT 'it''s ?' AS label, id FROM events WHERE id = ?"),
    "SELECT 'it''s ?' AS label, id FROM events WHERE id = $1"
  );
});

test('buildSessionCookie adds Secure flag when behind HTTPS', () => {
  const httpCookie = auth.buildSessionCookie('abc', 3600, false);
  const httpsCookie = auth.buildSessionCookie('abc', 3600, true);
  assert.ok(httpCookie.includes('HttpOnly'));
  assert.ok(!httpCookie.includes('Secure'));
  assert.ok(httpsCookie.includes('Secure'));
});
