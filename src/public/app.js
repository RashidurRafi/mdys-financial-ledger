(function () {
  'use strict';

  const core = window.FinanceCore;
  if (!core) return;

  const state = {
    user: null,
    settings: { contributorCanCreateCategories: false },
    account: null,
    events: [],
    categories: [],
    creators: [],
    transactions: [],
    users: [],
    auditLogs: [],
    activeView: 'dashboard',
    activeEventId: null,
    activeEvent: null,
    activeEventTransactions: [],
    showEventCreatedBanner: false,
    editingTxId: null,
    editingEventId: null,
    editingCategoryId: null,
    pendingConfirm: null,
    dashFilters: {
      search: '',
      eventId: '',
      categoryId: '',
      type: '',
      createdBy: '',
      dateFrom: '',
      dateTo: ''
    },
    evtFilters: {
      search: '',
      categoryId: '',
      type: ''
    },
    eventsStatusFilter: 'ALL',
    catsShowArchived: true,
    auditEntityFilter: ''
  };

  let statusTimer = null;

  function $(id) {
    return document.getElementById(id);
  }

  async function withSubmitLock(btn, busyText, fn) {
    if (!btn || btn.dataset.submitting === '1') return;
    const originalText = btn.textContent;
    btn.dataset.submitting = '1';
    btn.disabled = true;
    if (busyText) btn.textContent = busyText;
    try {
      await fn();
    } finally {
      delete btn.dataset.submitting;
      btn.disabled = false;
      btn.textContent = originalText;
    }
  }

  function isAdmin() {
    return Boolean(state.user && state.user.role === 'ADMIN');
  }

  function canAddTransaction() {
    return Boolean(state.user && (state.user.role === 'ADMIN' || state.user.role === 'CONTRIBUTOR'));
  }

  function canCreateCategory() {
    return Boolean(
      state.user &&
      (state.user.role === 'ADMIN' ||
        (state.user.role === 'CONTRIBUTOR' && state.settings.contributorCanCreateCategories))
    );
  }

  function announce(msg) {
    const region = $('status-region');
    if (statusTimer) {
      window.clearTimeout(statusTimer);
      statusTimer = null;
    }
    region.textContent = msg;
    region.hidden = false;
    statusTimer = window.setTimeout(function () {
      region.hidden = true;
      region.textContent = '';
    }, 4500);
  }

  function showGlobalError(msg) {
    const el = $('global-error');
    if (msg) {
      el.textContent = msg;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.hidden = true;
    }
  }

  function setFieldError(errorId, inputId, msg) {
    const errEl = $(errorId);
    const inputEl = inputId ? $(inputId) : null;
    if (errEl) {
      if (msg) {
        errEl.textContent = msg;
        errEl.hidden = false;
      } else {
        errEl.textContent = '';
        errEl.hidden = true;
      }
    }
    if (inputEl) {
      if (msg) {
        inputEl.setAttribute('aria-invalid', 'true');
      } else {
        inputEl.removeAttribute('aria-invalid');
      }
    }
  }

  async function api(path, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const fetchOpts = {
      method: opts.method || 'GET',
      credentials: 'same-origin',
      headers: {}
    };
    if (opts.body !== undefined) {
      fetchOpts.headers['Content-Type'] = 'application/json';
      fetchOpts.body = JSON.stringify(opts.body);
    }

    const res = await fetch(path, fetchOpts);
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : null;

    if (!res.ok) {
      if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/status') {
        state.user = null;
        showAuthScreen(false, 'Your session has expired. Please sign in again.');
      }
      const err = new Error((data && data.error) || 'Request failed (' + res.status + ').');
      err.status = res.status;
      err.fields = (data && data.fields) || {};
      throw err;
    }
    return data;
  }

  function buildQueryString(params) {
    const sp = new URLSearchParams();
    Object.keys(params).forEach(function (key) {
      const val = params[key];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        sp.set(key, String(val).trim());
      }
    });
    const str = sp.toString();
    return str ? '?' + str : '';
  }

  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  // ─── Auth & Bootstrapping ────────────────────────────────────────
  function showLoading() {
    $('loading-screen').hidden = false;
    $('auth-screen').hidden = true;
    $('app-shell').hidden = true;
  }

  function showAuthScreen(needsSetup, errorMsg) {
    $('loading-screen').hidden = true;
    $('app-shell').hidden = true;
    $('auth-screen').hidden = false;

    $('setup-form').hidden = !needsSetup;
    $('login-form').hidden = needsSetup;
    $('auth-subtitle').textContent = needsSetup
      ? 'Set up the first Admin account to get started'
      : 'Sign in to access the community ledger';

    const authErr = $('auth-error');
    if (errorMsg) {
      authErr.textContent = errorMsg;
      authErr.hidden = false;
    } else {
      authErr.textContent = '';
      authErr.hidden = true;
    }

    if (needsSetup) {
      $('setup-name').focus();
    } else {
      $('login-email').focus();
    }
  }

  function showAppShell() {
    $('loading-screen').hidden = true;
    $('auth-screen').hidden = true;
    $('app-shell').hidden = false;
    applyRoleVisibility();
  }

  function applyRoleVisibility() {
    const admin = isAdmin();
    const canAdd = canAddTransaction();

    $('header-user-name').textContent = state.user ? state.user.name : '';
    const roleBadge = $('header-user-role');
    roleBadge.textContent = state.user ? state.user.role : 'VIEWER';
    roleBadge.className = 'role-badge role-' + (state.user ? state.user.role : 'VIEWER');

    $('header-add-tx-btn').hidden = !canAdd;
    $('nav-categories-tab').hidden = !admin;
    $('nav-admin-tab').hidden = !admin;
    $('dash-export-csv-btn').hidden = !admin;
    $('dash-create-event-btn').hidden = !admin;
    $('dash-manage-cats-btn').hidden = !admin;
    $('events-create-btn').hidden = !admin;
    $('dash-tx-actions-th').hidden = !admin;
    $('evt-tx-actions-th').hidden = !admin;
  }

  async function init() {
    showLoading();
    renderColorSwatches();
    try {
      const status = await api('/api/auth/status');
      state.settings = status.settings || { contributorCanCreateCategories: false };
      if (status.needsSetup) {
        showAuthScreen(true, '');
        return;
      }
      if (!status.authenticated || !status.user) {
        showAuthScreen(false, '');
        return;
      }
      state.user = status.user;
      showAppShell();
      await loadDashboardData();
      switchView('dashboard');
    } catch (err) {
      showAuthScreen(false, err.message || 'Could not reach the ledger server.');
    }
  }

  // ─── Data Loading ────────────────────────────────────────────────
  async function loadDashboardData() {
    showGlobalError('');
    const data = await api('/api/dashboard');
    state.account = data.account;
    state.events = data.events || [];
    state.categories = data.categories || [];
    state.creators = data.creators || [];
    state.settings = data.settings || state.settings;

    const headerName = state.account ? state.account.name : 'MDYS Financial Account';
    $('header-account-name').textContent = headerName;
    $('dashboard-heading').textContent = headerName;
    $('dashboard-account-desc').textContent = (state.account && state.account.description)
      ? state.account.description
      : 'Cumulative deposits, expenditures, and event sub-ledgers';

    await loadDashboardTransactions();
    renderDashboard();
  }

  async function loadDashboardTransactions() {
    const qs = buildQueryString(state.dashFilters);
    const data = await api('/api/transactions' + qs);
    state.transactions = data.transactions || [];
    renderDashboardTransactions();
  }

  async function openEventDetail(eventId, showCreatedBanner) {
    state.activeEventId = eventId;
    state.showEventCreatedBanner = Boolean(showCreatedBanner);
    state.evtFilters = { search: '', categoryId: '', type: '' };
    $('evt-filter-search').value = '';
    $('evt-filter-category').value = '';
    $('evt-filter-type').value = '';

    await loadEventDetail();
    switchView('event-detail');
  }

  async function loadEventDetail() {
    if (!state.activeEventId) return;
    showGlobalError('');
    const qs = buildQueryString(state.evtFilters);
    const data = await api('/api/events/' + encodeURIComponent(state.activeEventId) + qs);
    state.activeEvent = data.event;
    state.activeEventTransactions = data.transactions || [];
    renderEventDetail();
  }

  async function loadAdminData() {
    if (!isAdmin()) return;
    const [usersRes, logsRes] = await Promise.all([
      api('/api/users'),
      api('/api/audit-logs' + buildQueryString({ entityType: state.auditEntityFilter }))
    ]);
    state.users = usersRes.users || [];
    state.auditLogs = logsRes.logs || [];
    renderAdminView();
  }

  // ─── Navigation ──────────────────────────────────────────────────
  function switchView(viewName) {
    if ((viewName === 'categories' || viewName === 'admin') && !isAdmin()) {
      showGlobalError('Permission denied: Admin access is required.');
      return;
    }

    state.activeView = viewName;
    const views = ['dashboard', 'events', 'event-detail', 'categories', 'admin'];
    for (let i = 0; i < views.length; i += 1) {
      const name = views[i];
      const section = $('view-' + name);
      if (section) section.hidden = name !== viewName;
    }

    const tabs = document.querySelectorAll('.nav-tab');
    tabs.forEach(function (tab) {
      const target = tab.getAttribute('data-view');
      const active = target === viewName || (viewName === 'event-detail' && target === 'events');
      tab.classList.toggle('is-active', active);
    });

    if (viewName === 'dashboard') {
      renderDashboard();
    } else if (viewName === 'events') {
      renderEventsView();
    } else if (viewName === 'event-detail') {
      renderEventDetail();
    } else if (viewName === 'categories') {
      renderCategoriesView();
    } else if (viewName === 'admin') {
      loadAdminData().catch(function (err) {
        showGlobalError(err.message);
      });
    }
  }

  // ─── Rendering: Dashboard ────────────────────────────────────────
  function renderDashboard() {
    const acc = state.account;
    if (acc) {
      $('kpi-total-deposits').textContent = core.formatCents(acc.totalDepositsCents);
      $('kpi-total-expenses').textContent = core.formatCents(acc.totalExpensesCents);
      $('kpi-tx-count').textContent = acc.transactionCount + ' total ' + (acc.transactionCount === 1 ? 'transaction' : 'transactions');

      const balCard = $('kpi-balance-card');
      balCard.classList.remove('is-positive', 'is-negative');
      if (acc.netBalanceCents < 0) {
        $('kpi-net-balance').textContent = '-' + core.formatCents(Math.abs(acc.netBalanceCents));
        balCard.classList.add('is-negative');
        $('kpi-balance-status').textContent = 'Deficit across all events';
      } else if (acc.netBalanceCents > 0) {
        $('kpi-net-balance').textContent = core.formatCents(acc.netBalanceCents);
        balCard.classList.add('is-positive');
        $('kpi-balance-status').textContent = 'Net surplus remaining';
      } else {
        $('kpi-net-balance').textContent = core.formatCents(0);
        $('kpi-balance-status').textContent = 'Break-even balance';
      }

      $('kpi-active-events').textContent = String(acc.activeEventsCount);
      $('kpi-total-events').textContent = acc.totalEventsCount + ' total ' + (acc.totalEventsCount === 1 ? 'event' : 'events');
    }

    renderDashboardEventsBreakdown();
    renderDashboardCategoryBreakdown();
    populateFilterDropdowns();
    renderDashboardTransactions();
  }

  function renderDashboardEventsBreakdown() {
    const tbody = $('dash-events-tbody');
    tbody.textContent = '';

    for (let i = 0; i < state.events.length; i += 1) {
      const ev = state.events[i];
      const tr = document.createElement('tr');

      const tdName = document.createElement('td');
      const linkBtn = createEl('button', 'link-btn', ev.name);
      linkBtn.type = 'button';
      linkBtn.addEventListener('click', function () {
        openEventDetail(ev.id, false).catch(function (err) {
          showGlobalError(err.message);
        });
      });
      tdName.appendChild(linkBtn);
      if (ev.status === 'CLOSED') {
        const badge = createEl('span', 'status-badge status-CLOSED', 'CLOSED');
        badge.style.marginLeft = '0.4rem';
        tdName.appendChild(badge);
      }
      tr.appendChild(tdName);

      tr.appendChild(createEl('td', 'cell-num amount-deposit', core.formatCents(ev.totalDepositsCents)));
      tr.appendChild(createEl('td', 'cell-num amount-expense', core.formatCents(ev.totalExpensesCents)));

      const netClass = ev.netBalanceCents < 0 ? 'amount-expense' : (ev.netBalanceCents > 0 ? 'amount-deposit' : '');
      const netText = ev.netBalanceCents < 0
        ? '-' + core.formatCents(Math.abs(ev.netBalanceCents))
        : core.formatCents(ev.netBalanceCents);
      tr.appendChild(createEl('td', 'cell-num ' + netClass, netText));

      const tdOpen = createEl('td', 'col-right');
      const openBtn = createEl('button', 'row-action-btn', 'Open');
      openBtn.type = 'button';
      openBtn.setAttribute('aria-label', 'Open ledger for ' + ev.name);
      openBtn.addEventListener('click', function () {
        openEventDetail(ev.id, false).catch(function (err) {
          showGlobalError(err.message);
        });
      });
      tdOpen.appendChild(openBtn);
      tr.appendChild(tdOpen);

      tbody.appendChild(tr);
    }
  }

  function renderDashboardCategoryBreakdown() {
    const container = $('dash-category-breakdown');
    container.textContent = '';

    const spendingCats = state.categories
      .filter(function (c) { return c.totalExpensesCents > 0; })
      .sort(function (a, b) { return b.totalExpensesCents - a.totalExpensesCents; })
      .slice(0, 8);

    if (spendingCats.length === 0) {
      container.appendChild(createEl('p', 'summary-meta', 'No expenses categorized yet.'));
      return;
    }

    const maxExpense = spendingCats[0].totalExpensesCents || 1;
    for (let i = 0; i < spendingCats.length; i += 1) {
      const cat = spendingCats[i];
      const pct = Math.max(4, Math.round((cat.totalExpensesCents / maxExpense) * 100));

      const item = createEl('button', 'cat-bar-item');
      item.type = 'button';
      item.title = 'Filter transactions by ' + cat.name;
      item.addEventListener('click', function () {
        state.dashFilters.categoryId = cat.id;
        $('dash-filter-category').value = cat.id;
        loadDashboardTransactions().catch(function (err) { showGlobalError(err.message); });
      });

      const top = createEl('div', 'cat-bar-top');
      const labelWrap = createEl('span', 'cat-pill');
      const dot = createEl('span', 'cat-dot');
      dot.style.backgroundColor = cat.color || '#475569';
      labelWrap.appendChild(dot);
      labelWrap.appendChild(document.createTextNode(cat.name));
      top.appendChild(labelWrap);
      top.appendChild(createEl('strong', '', core.formatCents(cat.totalExpensesCents)));

      const track = createEl('div', 'cat-bar-track');
      const fill = createEl('div', 'cat-bar-fill');
      fill.style.width = pct + '%';
      fill.style.backgroundColor = cat.color || '#0f766e';
      track.appendChild(fill);

      item.appendChild(top);
      item.appendChild(track);
      container.appendChild(item);
    }
  }

  function populateFilterDropdowns() {
    const dashEvt = $('dash-filter-event');
    dashEvt.textContent = '';
    dashEvt.appendChild(new Option('All events', ''));
    state.events.forEach(function (ev) {
      dashEvt.appendChild(new Option(ev.name, ev.id));
    });
    dashEvt.value = state.dashFilters.eventId;

    const dashCat = $('dash-filter-category');
    const evtCat = $('evt-filter-category');
    [dashCat, evtCat].forEach(function (select) {
      select.textContent = '';
      select.appendChild(new Option('All categories', ''));
      state.categories.forEach(function (c) {
        const suffix = c.isActive ? '' : ' (archived)';
        select.appendChild(new Option(c.name + suffix, c.id));
      });
    });
    dashCat.value = state.dashFilters.categoryId;
    evtCat.value = state.evtFilters.categoryId;

    const dashCreator = $('dash-filter-creator');
    dashCreator.textContent = '';
    dashCreator.appendChild(new Option('All users', ''));
    state.creators.forEach(function (u) {
      dashCreator.appendChild(new Option(u.name, u.id));
    });
    dashCreator.value = state.dashFilters.createdBy;
  }

  function hasActiveDashFilters() {
    const f = state.dashFilters;
    return Boolean(f.search || f.eventId || f.categoryId || f.type || f.createdBy || f.dateFrom || f.dateTo);
  }

  function buildTransactionRow(tx, includeEventCol) {
    const tr = document.createElement('tr');
    tr.appendChild(createEl('td', 'cell-date', core.formatDisplayDate(tx.date)));

    if (includeEventCol) {
      const tdEvt = document.createElement('td');
      const evtBtn = createEl('button', 'link-btn', tx.eventName);
      evtBtn.type = 'button';
      evtBtn.addEventListener('click', function () {
        openEventDetail(tx.eventId, false).catch(function (err) { showGlobalError(err.message); });
      });
      tdEvt.appendChild(evtBtn);
      tr.appendChild(tdEvt);
    } else {
      const tdType = document.createElement('td');
      tdType.appendChild(createEl('span', 'type-badge type-' + tx.type, tx.type === 'DEPOSIT' ? 'Deposit' : 'Expense'));
      tr.appendChild(tdType);
    }

    const tdCat = document.createElement('td');
    const catPill = createEl('span', 'cat-pill');
    const dot = createEl('span', 'cat-dot');
    dot.style.backgroundColor = tx.categoryColor || '#475569';
    catPill.appendChild(dot);
    catPill.appendChild(document.createTextNode(tx.categoryName + (tx.categoryIsActive ? '' : ' (archived)')));
    tdCat.appendChild(catPill);
    tr.appendChild(tdCat);

    const tdDetails = document.createElement('td');
    tdDetails.appendChild(createEl('div', 'cell-details-text', tx.details));
    if (tx.referenceNote) {
      tdDetails.appendChild(createEl('div', 'cell-ref', 'Ref: ' + tx.referenceNote));
    }
    tr.appendChild(tdDetails);

    if (includeEventCol) {
      const tdType2 = document.createElement('td');
      tdType2.appendChild(createEl('span', 'type-badge type-' + tx.type, tx.type === 'DEPOSIT' ? 'Deposit' : 'Expense'));
      tr.appendChild(tdType2);
    }

    const amtClass = tx.type === 'DEPOSIT' ? 'amount-deposit' : 'amount-expense';
    tr.appendChild(createEl('td', 'cell-num ' + amtClass, core.formatSignedCents(tx.amountCents, tx.type)));
    tr.appendChild(createEl('td', '', tx.createdByName || 'Unknown'));

    if (isAdmin()) {
      const tdActions = createEl('td', 'col-right');
      const wrap = createEl('div', 'row-actions');
      const editBtn = createEl('button', 'row-action-btn', 'Edit');
      editBtn.type = 'button';
      editBtn.setAttribute('aria-label', 'Edit transaction ' + tx.details.slice(0, 30));
      editBtn.addEventListener('click', function () {
        openTxModal(tx.eventId, tx);
      });

      const delBtn = createEl('button', 'row-action-btn row-action-delete', 'Delete');
      delBtn.type = 'button';
      delBtn.setAttribute('aria-label', 'Delete transaction ' + tx.details.slice(0, 30));
      delBtn.addEventListener('click', function () {
        requestConfirm(
          'Delete transaction?',
          'Permanently delete ' + tx.type + ' ' + core.formatCents(tx.amountCents) + ' under "' + tx.eventName + '"? Account and event totals will recalculate immediately.',
          'Delete',
          async function () {
            await api('/api/transactions/' + encodeURIComponent(tx.id), { method: 'DELETE' });
            announce('Transaction deleted and balances updated.');
            await refreshCurrentView();
          }
        );
      });

      wrap.appendChild(editBtn);
      wrap.appendChild(delBtn);
      tdActions.appendChild(wrap);
      tr.appendChild(tdActions);
    }

    return tr;
  }

  function renderDashboardTransactions() {
    const list = state.transactions;
    $('dash-tx-count-pill').textContent = String(list.length);
    $('dash-filter-reset-btn').hidden = !hasActiveDashFilters();

    const tbody = $('dash-tx-tbody');
    tbody.textContent = '';

    if (list.length === 0) {
      $('dash-tx-table-wrap').hidden = true;
      $('dash-tx-empty').hidden = false;
      const actions = $('dash-tx-empty-actions');
      actions.textContent = '';

      if (hasActiveDashFilters()) {
        $('dash-tx-empty-title').textContent = 'No matching transactions';
        $('dash-tx-empty-text').textContent = 'Try adjusting or clearing your filters.';
        const resetBtn = createEl('button', 'btn-secondary btn-sm', 'Clear filters');
        resetBtn.type = 'button';
        resetBtn.addEventListener('click', resetDashFilters);
        actions.appendChild(resetBtn);
      } else {
        $('dash-tx-empty-title').textContent = 'No transactions yet';
        $('dash-tx-empty-text').textContent = 'Record your first deposit or expense to start tracking MDYS funds.';
        if (canAddTransaction()) {
          const addBtn = createEl('button', 'btn-primary btn-sm', '+ Add Transaction');
          addBtn.type = 'button';
          addBtn.addEventListener('click', function () { openTxModal(null, null); });
          actions.appendChild(addBtn);
        }
      }
      return;
    }

    $('dash-tx-empty').hidden = true;
    $('dash-tx-table-wrap').hidden = false;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < list.length; i += 1) {
      frag.appendChild(buildTransactionRow(list[i], true));
    }
    tbody.appendChild(frag);
  }

  function resetDashFilters() {
    state.dashFilters = {
      search: '',
      eventId: '',
      categoryId: '',
      type: '',
      createdBy: '',
      dateFrom: '',
      dateTo: ''
    };
    $('dash-filter-search').value = '';
    $('dash-filter-event').value = '';
    $('dash-filter-category').value = '';
    $('dash-filter-type').value = '';
    $('dash-filter-creator').value = '';
    $('dash-filter-from').value = '';
    $('dash-filter-to').value = '';
    loadDashboardTransactions().catch(function (err) { showGlobalError(err.message); });
  }

  // ─── Rendering: Events Directory ─────────────────────────────────
  function renderEventsView() {
    const grid = $('events-grid');
    grid.textContent = '';

    const filtered = state.events.filter(function (ev) {
      return state.eventsStatusFilter === 'ALL' || ev.status === state.eventsStatusFilter;
    });

    if (filtered.length === 0) {
      $('events-empty').hidden = false;
      return;
    }
    $('events-empty').hidden = true;

    for (let i = 0; i < filtered.length; i += 1) {
      const ev = filtered[i];
      const card = createEl('article', 'event-card');

      const head = createEl('div', 'event-card-head');
      head.appendChild(createEl('h2', 'event-card-title', ev.name));
      head.appendChild(createEl('span', 'status-badge status-' + ev.status, ev.status));
      card.appendChild(head);

      card.appendChild(createEl('p', 'event-card-desc', ev.description || 'No description provided.'));

      const stats = createEl('div', 'event-mini-stats');
      const d1 = createEl('div');
      d1.appendChild(createEl('span', '', 'Deposits'));
      d1.appendChild(createEl('strong', 'amount-deposit', core.formatCents(ev.totalDepositsCents)));
      const d2 = createEl('div');
      d2.appendChild(createEl('span', '', 'Spent'));
      d2.appendChild(createEl('strong', 'amount-expense', core.formatCents(ev.totalExpensesCents)));
      const d3 = createEl('div');
      d3.appendChild(createEl('span', '', 'Net'));
      const netStr = ev.netBalanceCents < 0 ? '-' + core.formatCents(Math.abs(ev.netBalanceCents)) : core.formatCents(ev.netBalanceCents);
      d3.appendChild(createEl('strong', ev.netBalanceCents < 0 ? 'amount-expense' : 'amount-deposit', netStr));
      stats.appendChild(d1);
      stats.appendChild(d2);
      stats.appendChild(d3);
      card.appendChild(stats);

      if (ev.targetBudgetCents !== null && ev.targetBudgetCents > 0) {
        const pct = Math.min(100, Math.round((ev.totalExpensesCents / ev.targetBudgetCents) * 100));
        const prog = createEl('div', 'budget-progress');
        const bar = createEl('div', 'budget-progress-bar' + (ev.totalExpensesCents > ev.targetBudgetCents ? ' is-over' : ''));
        bar.style.width = pct + '%';
        prog.appendChild(bar);
        card.appendChild(prog);
      }

      const footer = createEl('div', 'event-card-footer');
      footer.appendChild(createEl('span', 'summary-meta', ev.transactionCount + ' transaction' + (ev.transactionCount === 1 ? '' : 's')));
      const btnWrap = createEl('div', 'row-actions');
      if (isAdmin()) {
        const editBtn = createEl('button', 'btn-secondary btn-sm', 'Edit');
        editBtn.type = 'button';
        editBtn.addEventListener('click', function () { openEventModal(ev); });
        btnWrap.appendChild(editBtn);
      }
      const openBtn = createEl('button', 'btn-primary btn-sm', 'Open Ledger');
      openBtn.type = 'button';
      openBtn.addEventListener('click', function () {
        openEventDetail(ev.id, false).catch(function (err) { showGlobalError(err.message); });
      });
      btnWrap.appendChild(openBtn);
      footer.appendChild(btnWrap);

      card.appendChild(footer);
      grid.appendChild(card);
    }
  }

  // ─── Rendering: Event Detail Ledger ──────────────────────────────
  function renderEventDetail() {
    const ev = state.activeEvent;
    if (!ev) return;

    $('event-created-banner').hidden = !state.showEventCreatedBanner;
    $('event-detail-title').textContent = ev.name;
    const statusBadge = $('event-detail-status');
    statusBadge.textContent = ev.status;
    statusBadge.className = 'status-badge status-' + ev.status;
    $('event-detail-desc').textContent = ev.description || 'Event sub-ledger linked to MDYS Financial Account.';

    const dateParts = [];
    if (ev.startDate) dateParts.push('Start: ' + core.formatDisplayDate(ev.startDate));
    if (ev.endDate) dateParts.push('End: ' + core.formatDisplayDate(ev.endDate));
    const datesEl = $('event-detail-dates');
    if (dateParts.length > 0) {
      datesEl.textContent = dateParts.join('  •  ');
      datesEl.hidden = false;
    } else {
      datesEl.hidden = true;
    }

    const canAddToEvent = isAdmin() || (state.user && state.user.role === 'CONTRIBUTOR' && ev.status === 'ACTIVE');
    $('event-add-tx-btn').hidden = !canAddToEvent;
    $('banner-add-tx-btn').hidden = !canAddToEvent;
    $('event-export-csv-btn').hidden = !isAdmin();
    $('event-edit-btn').hidden = !isAdmin();
    $('event-toggle-status-btn').hidden = !isAdmin() || ev.isGeneral;
    $('event-toggle-status-btn').textContent = ev.status === 'ACTIVE' ? 'Close Event' : 'Reopen Event';
    $('event-delete-btn').hidden = !isAdmin() || ev.isGeneral || ev.transactionCount > 0;

    $('evt-kpi-deposits').textContent = core.formatCents(ev.totalDepositsCents);
    $('evt-kpi-expenses').textContent = core.formatCents(ev.totalExpensesCents);

    const netCard = $('evt-kpi-net-card');
    netCard.classList.remove('is-positive', 'is-negative');
    if (ev.netBalanceCents < 0) {
      $('evt-kpi-net').textContent = '-' + core.formatCents(Math.abs(ev.netBalanceCents));
      netCard.classList.add('is-negative');
    } else if (ev.netBalanceCents > 0) {
      $('evt-kpi-net').textContent = core.formatCents(ev.netBalanceCents);
      netCard.classList.add('is-positive');
    } else {
      $('evt-kpi-net').textContent = core.formatCents(0);
    }

    const progWrap = $('evt-budget-progress');
    if (ev.targetBudgetCents !== null && ev.targetBudgetCents > 0) {
      $('evt-kpi-fourth-label').textContent = 'Budget Remaining';
      const rem = ev.budgetRemainingCents;
      $('evt-kpi-fourth-value').textContent = rem < 0 ? '-' + core.formatCents(Math.abs(rem)) : core.formatCents(rem);
      $('evt-kpi-fourth-meta').textContent = 'Target budget: ' + core.formatCents(ev.targetBudgetCents);
      const pct = Math.min(100, Math.round((ev.totalExpensesCents / ev.targetBudgetCents) * 100));
      const bar = $('evt-budget-progress-bar');
      bar.style.width = pct + '%';
      bar.classList.toggle('is-over', rem < 0);
      progWrap.hidden = false;
    } else {
      $('evt-kpi-fourth-label').textContent = 'Transactions';
      $('evt-kpi-fourth-value').textContent = String(ev.transactionCount);
      $('evt-kpi-fourth-meta').textContent = 'No target budget set';
      progWrap.hidden = true;
    }

    populateFilterDropdowns();
    const hasFilter = Boolean(state.evtFilters.search || state.evtFilters.categoryId || state.evtFilters.type);
    $('evt-filter-reset-btn').hidden = !hasFilter;

    const list = state.activeEventTransactions;
    $('evt-tx-count-pill').textContent = String(list.length);
    const tbody = $('evt-tx-tbody');
    tbody.textContent = '';

    if (list.length === 0) {
      $('evt-tx-table-wrap').hidden = true;
      $('evt-tx-empty').hidden = false;
      const actions = $('evt-tx-empty-actions');
      actions.textContent = '';
      if (hasFilter) {
        $('evt-tx-empty-title').textContent = 'No matching transactions';
        $('evt-tx-empty-text').textContent = 'Try adjusting your search or filter selections.';
      } else {
        $('evt-tx-empty-title').textContent = 'No transactions in this event yet — add your first expense';
        $('evt-tx-empty-text').textContent = 'Log deposits or expenses directly under "' + ev.name + '".';
        if (canAddToEvent) {
          const addBtn = createEl('button', 'btn-primary btn-sm', '+ Add Transaction');
          addBtn.type = 'button';
          addBtn.addEventListener('click', function () { openTxModal(ev.id, null); });
          actions.appendChild(addBtn);
        }
      }
      return;
    }

    $('evt-tx-empty').hidden = true;
    $('evt-tx-table-wrap').hidden = false;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < list.length; i += 1) {
      frag.appendChild(buildTransactionRow(list[i], false));
    }
    tbody.appendChild(frag);
  }

  // ─── Rendering: Categories View (Admin) ──────────────────────────
  function renderCategoriesView() {
    const tbody = $('cats-tbody');
    tbody.textContent = '';

    const list = state.categories.filter(function (c) {
      return state.catsShowArchived || c.isActive;
    });

    for (let i = 0; i < list.length; i += 1) {
      const cat = list[i];
      const tr = document.createElement('tr');

      const tdName = document.createElement('td');
      const pill = createEl('span', 'cat-pill');
      const dot = createEl('span', 'cat-dot');
      dot.style.backgroundColor = cat.color || '#475569';
      pill.appendChild(dot);
      pill.appendChild(document.createTextNode(cat.name));
      tdName.appendChild(pill);
      tr.appendChild(tdName);

      const tdType = document.createElement('td');
      tdType.appendChild(createEl('span', 'type-badge type-' + cat.type, cat.type));
      tr.appendChild(tdType);

      const tdStatus = document.createElement('td');
      tdStatus.appendChild(createEl('span', 'status-badge ' + (cat.isActive ? 'status-ACTIVE' : 'status-ARCHIVED'), cat.isActive ? 'ACTIVE' : 'ARCHIVED'));
      tr.appendChild(tdStatus);

      tr.appendChild(createEl('td', 'cell-num', cat.usageCount + ' tx'));
      tr.appendChild(createEl('td', 'cell-num amount-deposit', core.formatCents(cat.totalDepositsCents)));
      tr.appendChild(createEl('td', 'cell-num amount-expense', core.formatCents(cat.totalExpensesCents)));

      const tdActions = createEl('td', 'col-right');
      const wrap = createEl('div', 'row-actions');

      const editBtn = createEl('button', 'row-action-btn', 'Edit');
      editBtn.type = 'button';
      editBtn.addEventListener('click', function () { openCategoryModal(cat); });

      const archiveBtn = createEl('button', 'row-action-btn', cat.isActive ? 'Archive' : 'Reactivate');
      archiveBtn.type = 'button';
      archiveBtn.addEventListener('click', function () {
        toggleCategoryActive(cat);
      });

      const delBtn = createEl('button', 'row-action-btn row-action-delete', 'Delete');
      delBtn.type = 'button';
      if (cat.usageCount > 0) {
        delBtn.disabled = true;
        delBtn.title = 'Used by ' + cat.usageCount + ' transaction(s) — archive instead.';
      } else {
        delBtn.addEventListener('click', function () {
          requestConfirm(
            'Delete category?',
            'Delete unused category "' + cat.name + '"?',
            'Delete',
            async function () {
              await api('/api/categories/' + encodeURIComponent(cat.id), { method: 'DELETE' });
              announce('Category deleted.');
              await loadDashboardData();
              renderCategoriesView();
            }
          );
        });
      }

      wrap.appendChild(editBtn);
      wrap.appendChild(archiveBtn);
      wrap.appendChild(delBtn);
      tdActions.appendChild(wrap);
      tr.appendChild(tdActions);

      tbody.appendChild(tr);
    }
  }

  async function toggleCategoryActive(cat) {
    try {
      await api('/api/categories/' + encodeURIComponent(cat.id), {
        method: 'PATCH',
        body: { isActive: !cat.isActive }
      });
      announce(cat.isActive ? 'Category archived.' : 'Category reactivated.');
      await loadDashboardData();
      renderCategoriesView();
    } catch (err) {
      showGlobalError(err.message);
    }
  }

  // ─── Rendering: Admin Controls ───────────────────────────────────
  function renderAdminView() {
    if (state.account) {
      $('account-name-input').value = state.account.name;
      $('account-desc-input').value = state.account.description || '';
    }
    $('setting-contrib-categories').checked = Boolean(state.settings.contributorCanCreateCategories);

    checkLegacyLocalStorage();

    const usersTbody = $('admin-users-tbody');
    usersTbody.textContent = '';
    for (let i = 0; i < state.users.length; i += 1) {
      const u = state.users[i];
      const tr = document.createElement('tr');
      tr.appendChild(createEl('td', '', u.name));
      tr.appendChild(createEl('td', '', u.email));

      const tdRole = document.createElement('td');
      const roleSelect = document.createElement('select');
      roleSelect.className = 'control control-compact';
      roleSelect.setAttribute('aria-label', 'Role for ' + u.name);
      ['ADMIN', 'CONTRIBUTOR', 'VIEWER'].forEach(function (r) {
        roleSelect.appendChild(new Option(r, r));
      });
      roleSelect.value = u.role;
      roleSelect.addEventListener('change', async function () {
        try {
          await api('/api/users/' + encodeURIComponent(u.id), {
            method: 'PATCH',
            body: { role: roleSelect.value }
          });
          announce('Updated role for ' + u.name + ' to ' + roleSelect.value + '.');
          await loadAdminData();
        } catch (err) {
          roleSelect.value = u.role;
          showGlobalError(err.message);
        }
      });
      tdRole.appendChild(roleSelect);
      tr.appendChild(tdRole);

      const tdStatus = document.createElement('td');
      tdStatus.appendChild(createEl('span', 'status-badge ' + (u.isActive ? 'status-ACTIVE' : 'status-CLOSED'), u.isActive ? 'ACTIVE' : 'DISABLED'));
      tr.appendChild(tdStatus);

      const tdAct = createEl('td', 'col-right');
      const toggleBtn = createEl('button', 'row-action-btn', u.isActive ? 'Disable' : 'Enable');
      toggleBtn.type = 'button';
      toggleBtn.addEventListener('click', async function () {
        try {
          await api('/api/users/' + encodeURIComponent(u.id), {
            method: 'PATCH',
            body: { isActive: !u.isActive }
          });
          announce(u.isActive ? 'User disabled.' : 'User enabled.');
          await loadAdminData();
        } catch (err) {
          showGlobalError(err.message);
        }
      });
      tdAct.appendChild(toggleBtn);
      const resetBtn = createEl('button', 'row-action-btn', 'Reset Password');
      resetBtn.type = 'button';
      resetBtn.addEventListener('click', async function () {
        const nextPassword = window.prompt('Enter a new password for ' + u.name + ' (min 8 chars):');
        if (nextPassword === null) return;
        try {
          await api('/api/users/' + encodeURIComponent(u.id) + '/reset-password', {
            method: 'POST',
            body: { newPassword: nextPassword }
          });
          announce('Password reset for ' + u.name + '. Active sessions were signed out.');
          await loadAdminData();
        } catch (err) {
          showGlobalError(err.message);
        }
      });
      tdAct.appendChild(resetBtn);
      tr.appendChild(tdAct);

      usersTbody.appendChild(tr);
    }

    const auditTbody = $('admin-audit-tbody');
    auditTbody.textContent = '';
    if (state.auditLogs.length === 0) {
      const tr = document.createElement('tr');
      const td = createEl('td', 'summary-meta', 'No audit events recorded yet.');
      td.colSpan = 4;
      tr.appendChild(td);
      auditTbody.appendChild(tr);
    } else {
      for (let i = 0; i < state.auditLogs.length; i += 1) {
        const log = state.auditLogs[i];
        const tr = document.createElement('tr');
        tr.appendChild(createEl('td', 'cell-date', core.formatDateTime(log.createdAt)));
        tr.appendChild(createEl('td', '', log.actorName + ' (' + log.actorRole + ')'));
        tr.appendChild(createEl('td', '', log.action));
        tr.appendChild(createEl('td', '', log.summary));
        auditTbody.appendChild(tr);
      }
    }
  }

  function checkLegacyLocalStorage() {
    try {
      const loaded = core.loadTransactions(window.localStorage);
      const box = $('legacy-import-box');
      if (!loaded.error && loaded.transactions.length > 0) {
        $('legacy-import-summary').textContent =
          loaded.transactions.length + ' saved entry(ies) found from the previous single-user tracker.';
        box.hidden = false;
      } else {
        box.hidden = true;
      }
    } catch (_err) {
      $('legacy-import-box').hidden = true;
    }
  }

  // ─── Modals: Transaction ─────────────────────────────────────────
  function getTxModalType() {
    return $('tx-type-deposit').checked ? 'DEPOSIT' : 'EXPENSE';
  }

  function populateTxCategoryOptions(txType, preferredCatId) {
    const select = $('tx-category');
    select.textContent = '';
    select.appendChild(new Option('Select a category', ''));

    const allowed = state.categories.filter(function (c) {
      const matchesType = c.type === 'BOTH' || c.type === txType;
      const keepArchived = !c.isActive && c.id === preferredCatId;
      return matchesType && (c.isActive || keepArchived);
    });

    allowed.forEach(function (c) {
      const label = c.name + (c.isActive ? '' : ' (archived)');
      select.appendChild(new Option(label, c.id));
    });

    if (preferredCatId && allowed.some(function (c) { return c.id === preferredCatId; })) {
      select.value = preferredCatId;
    } else {
      select.value = '';
    }
  }

  function clearTxErrors() {
    $('tx-form-global-error').hidden = true;
    setFieldError('tx-event-error', 'tx-event', '');
    setFieldError('tx-category-error', 'tx-category', '');
    setFieldError('tx-amount-error', 'tx-amount', '');
    setFieldError('tx-date-error', 'tx-date', '');
    setFieldError('tx-details-error', 'tx-details', '');
    setFieldError('tx-reference-error', 'tx-reference', '');
  }

  function openTxModal(preselectedEventId, existingTx) {
    clearTxErrors();
    $('tx-inline-cat-panel').hidden = true;
    $('tx-inline-cat-toggle').hidden = !canCreateCategory();

    state.editingTxId = existingTx ? existingTx.id : null;
    $('tx-dialog-title').textContent = existingTx ? 'Edit Transaction' : 'Add Transaction';
    $('tx-submit-btn').textContent = existingTx ? 'Save Changes' : 'Save Transaction';

    const txType = existingTx ? existingTx.type : 'EXPENSE';
    $('tx-type-deposit').checked = txType === 'DEPOSIT';
    $('tx-type-expense').checked = txType === 'EXPENSE';

    const evtSelect = $('tx-event');
    evtSelect.textContent = '';
    const availableEvents = state.events.filter(function (e) {
      return isAdmin() || e.status === 'ACTIVE' || (existingTx && e.id === existingTx.eventId);
    });
    availableEvents.forEach(function (e) {
      evtSelect.appendChild(new Option(e.name + (e.status === 'CLOSED' ? ' (closed)' : ''), e.id));
    });

    if (existingTx) {
      evtSelect.value = existingTx.eventId;
    } else if (preselectedEventId && availableEvents.some(function (e) { return e.id === preselectedEventId; })) {
      evtSelect.value = preselectedEventId;
    } else {
      const general = availableEvents.find(function (e) { return e.isGeneral; }) || availableEvents[0];
      evtSelect.value = general ? general.id : '';
    }

    populateTxCategoryOptions(txType, existingTx ? existingTx.categoryId : '');
    $('tx-amount').value = existingTx ? (existingTx.amountCents / 100).toFixed(2) : '';
    $('tx-date').value = existingTx ? existingTx.date : core.getTodayDateString();
    $('tx-details').value = existingTx ? existingTx.details : '';
    $('tx-reference').value = existingTx ? (existingTx.referenceNote || '') : '';

    $('tx-dialog').showModal();
    $('tx-amount').focus();
  }

  // ─── Modals: Event ───────────────────────────────────────────────
  function clearEventErrors() {
    $('event-form-global-error').hidden = true;
    setFieldError('event-name-error', 'event-name', '');
    setFieldError('event-desc-error', 'event-desc', '');
    setFieldError('event-budget-error', 'event-budget', '');
    setFieldError('event-start-error', 'event-start', '');
    setFieldError('event-end-error', 'event-end', '');
  }

  function openEventModal(existingEvent) {
    clearEventErrors();
    state.editingEventId = existingEvent ? existingEvent.id : null;
    $('event-dialog-title').textContent = existingEvent ? 'Edit Event' : 'Create Event';
    $('event-submit-btn').textContent = existingEvent ? 'Save Changes' : 'Create Event';

    $('event-name').value = existingEvent ? existingEvent.name : '';
    $('event-desc').value = existingEvent ? existingEvent.description : '';
    $('event-budget').value = existingEvent && existingEvent.targetBudgetCents !== null
      ? (existingEvent.targetBudgetCents / 100).toFixed(2)
      : '';
    $('event-status').value = existingEvent ? existingEvent.status : 'ACTIVE';
    $('event-status').disabled = Boolean(existingEvent && existingEvent.isGeneral);
    $('event-start').value = existingEvent ? (existingEvent.startDate || '') : '';
    $('event-end').value = existingEvent ? (existingEvent.endDate || '') : '';

    $('event-dialog').showModal();
    $('event-name').focus();
  }

  // ─── Modals: Category ────────────────────────────────────────────
  function renderColorSwatches() {
    const wrap = $('cat-color-swatches');
    wrap.textContent = '';
    core.CATEGORY_COLORS.forEach(function (hex) {
      const btn = createEl('button', 'color-swatch');
      btn.type = 'button';
      btn.style.backgroundColor = hex;
      btn.setAttribute('aria-label', 'Select color ' + hex);
      btn.addEventListener('click', function () {
        $('cat-color').value = hex;
        updateSelectedSwatch();
      });
      wrap.appendChild(btn);
    });
    updateSelectedSwatch();
  }

  function updateSelectedSwatch() {
    const current = $('cat-color').value.toLowerCase();
    const swatches = document.querySelectorAll('.color-swatch');
    swatches.forEach(function (btn, idx) {
      btn.classList.toggle('is-selected', core.CATEGORY_COLORS[idx].toLowerCase() === current);
    });
  }

  function openCategoryModal(existingCat) {
    $('cat-form-global-error').hidden = true;
    setFieldError('cat-name-error', 'cat-name', '');
    state.editingCategoryId = existingCat ? existingCat.id : null;
    $('cat-dialog-title').textContent = existingCat ? 'Edit Category' : 'New Category';
    $('cat-name').value = existingCat ? existingCat.name : '';
    $('cat-type').value = existingCat ? existingCat.type : 'EXPENSE';
    $('cat-color').value = existingCat ? (existingCat.color || '#0f766e') : '#0f766e';
    updateSelectedSwatch();
    $('category-dialog').showModal();
    $('cat-name').focus();
  }

  // ─── Confirmation Dialog ─────────────────────────────────────────
  function requestConfirm(title, message, okLabel, onConfirm) {
    state.pendingConfirm = onConfirm;
    $('confirm-dialog-title').textContent = title;
    $('confirm-dialog-desc').textContent = message;
    $('confirm-ok-btn').textContent = okLabel || 'Confirm';
    $('confirm-dialog').showModal();
    $('confirm-cancel-btn').focus();
  }

  function closeConfirm() {
    state.pendingConfirm = null;
    if ($('confirm-dialog').open) $('confirm-dialog').close();
  }

  async function refreshCurrentView() {
    await loadDashboardData();
    if (state.activeView === 'event-detail' && state.activeEventId) {
      await loadEventDetail();
    } else if (state.activeView === 'events') {
      renderEventsView();
    } else if (state.activeView === 'categories') {
      renderCategoriesView();
    } else if (state.activeView === 'admin') {
      await loadAdminData();
    }
  }

  function downloadCsv(url) {
    window.location.href = url;
  }

  // ─── Event Wiring ────────────────────────────────────────────────
  $('setup-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    $('auth-error').hidden = true;
    setFieldError('setup-name-error', 'setup-name', '');
    setFieldError('setup-email-error', 'setup-email', '');
    setFieldError('setup-password-error', 'setup-password', '');
    await withSubmitLock($('setup-submit-btn'), 'Creating…', async function () {
      try {
        const data = await api('/api/auth/setup', {
          method: 'POST',
          body: {
            name: $('setup-name').value,
            email: $('setup-email').value,
            password: $('setup-password').value
          }
        });
        state.user = data.user;
        state.settings = data.settings;
        showAppShell();
        await loadDashboardData();
        switchView('dashboard');
        announce('Admin account created. Welcome to MDYS Financial Account!');
      } catch (err) {
        if (err.fields) {
          setFieldError('setup-name-error', 'setup-name', err.fields.name || '');
          setFieldError('setup-email-error', 'setup-email', err.fields.email || '');
          setFieldError('setup-password-error', 'setup-password', err.fields.password || '');
        }
        $('auth-error').textContent = err.message;
        $('auth-error').hidden = false;
      }
    });
  });

  $('login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    $('auth-error').hidden = true;
    await withSubmitLock($('login-submit-btn'), 'Signing in…', async function () {
      try {
        const data = await api('/api/auth/login', {
          method: 'POST',
          body: {
            email: $('login-email').value,
            password: $('login-password').value
          }
        });
        state.user = data.user;
        state.settings = data.settings;
        $('login-password').value = '';
        showAppShell();
        await loadDashboardData();
        switchView('dashboard');
      } catch (err) {
        $('auth-error').textContent = err.message;
        $('auth-error').hidden = false;
      }
    });
  });

  $('logout-btn').addEventListener('click', async function () {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch (_err) {
      // clear client state regardless
    }
    state.user = null;
    state.transactions = [];
    state.events = [];
    state.categories = [];
    showAuthScreen(false, '');
  });

  $('brand-home-btn').addEventListener('click', function () {
    switchView('dashboard');
  });

  document.querySelectorAll('.nav-tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      switchView(tab.getAttribute('data-view'));
    });
  });

  $('header-add-tx-btn').addEventListener('click', function () {
    const preselect = state.activeView === 'event-detail' ? state.activeEventId : null;
    openTxModal(preselect, null);
  });

  $('dash-create-event-btn').addEventListener('click', function () { openEventModal(null); });
  $('events-create-btn').addEventListener('click', function () { openEventModal(null); });
  $('dash-view-all-events-btn').addEventListener('click', function () { switchView('events'); });
  $('dash-manage-cats-btn').addEventListener('click', function () { switchView('categories'); });
  $('dash-export-csv-btn').addEventListener('click', function () {
    downloadCsv('/api/exports/csv' + buildQueryString(state.dashFilters));
  });
  $('admin-export-csv-btn').addEventListener('click', function () {
    downloadCsv('/api/exports/csv');
  });

  // Dashboard filters
  let searchTimer = null;
  $('dash-filter-search').addEventListener('input', function () {
    state.dashFilters.search = $('dash-filter-search').value;
    if (searchTimer) window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(function () {
      loadDashboardTransactions().catch(function (err) { showGlobalError(err.message); });
    }, 220);
  });

  ['event', 'category', 'type', 'creator', 'from', 'to'].forEach(function (key) {
    const idMap = {
      event: 'dash-filter-event',
      category: 'dash-filter-category',
      type: 'dash-filter-type',
      creator: 'dash-filter-creator',
      from: 'dash-filter-from',
      to: 'dash-filter-to'
    };
    const stateMap = {
      event: 'eventId',
      category: 'categoryId',
      type: 'type',
      creator: 'createdBy',
      from: 'dateFrom',
      to: 'dateTo'
    };
    $(idMap[key]).addEventListener('change', function () {
      state.dashFilters[stateMap[key]] = $(idMap[key]).value;
      loadDashboardTransactions().catch(function (err) { showGlobalError(err.message); });
    });
  });

  $('dash-filter-reset-btn').addEventListener('click', resetDashFilters);

  // Events directory filter
  $('events-status-filter').addEventListener('change', function () {
    state.eventsStatusFilter = $('events-status-filter').value;
    renderEventsView();
  });

  // Event Detail actions
  $('event-back-btn').addEventListener('click', function () {
    state.showEventCreatedBanner = false;
    switchView('events');
  });
  $('event-add-tx-btn').addEventListener('click', function () {
    openTxModal(state.activeEventId, null);
  });
  $('banner-add-tx-btn').addEventListener('click', function () {
    openTxModal(state.activeEventId, null);
  });
  $('event-export-csv-btn').addEventListener('click', function () {
    if (state.activeEventId) {
      downloadCsv('/api/exports/csv?eventId=' + encodeURIComponent(state.activeEventId));
    }
  });
  $('event-edit-btn').addEventListener('click', function () {
    if (state.activeEvent) openEventModal(state.activeEvent);
  });
  $('event-toggle-status-btn').addEventListener('click', async function () {
    if (!state.activeEvent) return;
    const nextStatus = state.activeEvent.status === 'ACTIVE' ? 'CLOSED' : 'ACTIVE';
    try {
      await api('/api/events/' + encodeURIComponent(state.activeEvent.id), {
        method: 'PATCH',
        body: { status: nextStatus }
      });
      announce('Event marked as ' + nextStatus + '.');
      await refreshCurrentView();
    } catch (err) {
      showGlobalError(err.message);
    }
  });
  $('event-delete-btn').addEventListener('click', function () {
    if (!state.activeEvent) return;
    requestConfirm(
      'Delete event?',
      'Delete empty event "' + state.activeEvent.name + '"?',
      'Delete',
      async function () {
        await api('/api/events/' + encodeURIComponent(state.activeEvent.id), { method: 'DELETE' });
        announce('Event deleted.');
        state.activeEventId = null;
        await loadDashboardData();
        switchView('events');
      }
    );
  });

  let evtSearchTimer = null;
  $('evt-filter-search').addEventListener('input', function () {
    state.evtFilters.search = $('evt-filter-search').value;
    if (evtSearchTimer) window.clearTimeout(evtSearchTimer);
    evtSearchTimer = window.setTimeout(function () {
      loadEventDetail().catch(function (err) { showGlobalError(err.message); });
    }, 220);
  });
  $('evt-filter-category').addEventListener('change', function () {
    state.evtFilters.categoryId = $('evt-filter-category').value;
    loadEventDetail().catch(function (err) { showGlobalError(err.message); });
  });
  $('evt-filter-type').addEventListener('change', function () {
    state.evtFilters.type = $('evt-filter-type').value;
    loadEventDetail().catch(function (err) { showGlobalError(err.message); });
  });
  $('evt-filter-reset-btn').addEventListener('click', function () {
    state.evtFilters = { search: '', categoryId: '', type: '' };
    $('evt-filter-search').value = '';
    $('evt-filter-category').value = '';
    $('evt-filter-type').value = '';
    loadEventDetail().catch(function (err) { showGlobalError(err.message); });
  });

  // Categories view
  $('cats-show-archived').addEventListener('change', function () {
    state.catsShowArchived = $('cats-show-archived').checked;
    renderCategoriesView();
  });
  $('cats-create-btn').addEventListener('click', function () {
    openCategoryModal(null);
  });

  // Admin view
  $('account-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      const data = await api('/api/account', {
        method: 'PATCH',
        body: {
          name: $('account-name-input').value,
          description: $('account-desc-input').value
        }
      });
      state.account = data.account;
      $('header-account-name').textContent = state.account.name;
      $('dashboard-heading').textContent = state.account.name;
      announce('Account info updated.');
      await loadAdminData();
    } catch (err) {
      showGlobalError(err.message);
    }
  });

  $('setting-contrib-categories').addEventListener('change', async function () {
    try {
      const data = await api('/api/settings', {
        method: 'PATCH',
        body: { contributorCanCreateCategories: $('setting-contrib-categories').checked }
      });
      state.settings = data.settings;
      announce('Category permission updated.');
      await loadAdminData();
    } catch (err) {
      showGlobalError(err.message);
    }
  });

  $('create-user-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    setFieldError('new-user-name-error', 'new-user-name', '');
    setFieldError('new-user-email-error', 'new-user-email', '');
    setFieldError('new-user-password-error', 'new-user-password', '');
    try {
      const data = await api('/api/users', {
        method: 'POST',
        body: {
          name: $('new-user-name').value,
          email: $('new-user-email').value,
          password: $('new-user-password').value,
          role: $('new-user-role').value
        }
      });
      $('create-user-form').reset();
      announce('Created user ' + data.user.name + ' (' + data.user.role + ').');
      await loadDashboardData();
      await loadAdminData();
    } catch (err) {
      if (err.fields) {
        setFieldError('new-user-name-error', 'new-user-name', err.fields.name || '');
        setFieldError('new-user-email-error', 'new-user-email', err.fields.email || '');
        setFieldError('new-user-password-error', 'new-user-password', err.fields.password || '');
      }
      showGlobalError(err.message);
    }
  });

  $('audit-entity-filter').addEventListener('change', function () {
    state.auditEntityFilter = $('audit-entity-filter').value;
    loadAdminData().catch(function (err) { showGlobalError(err.message); });
  });

  $('legacy-import-btn').addEventListener('click', function () {
    const loaded = core.loadTransactions(window.localStorage);
    if (loaded.transactions.length === 0) return;
    requestConfirm(
      'Import legacy browser entries?',
      'Import ' + loaded.transactions.length + ' legacy transaction(s) into "General / Unallocated"? Existing categories will be reused or created automatically.',
      'Import',
      async function () {
        const res = await api('/api/import/legacy', {
          method: 'POST',
          body: { transactions: loaded.transactions }
        });
        window.localStorage.removeItem(core.STORAGE_KEY);
        announce('Imported ' + res.imported + ' transaction(s) into General / Unallocated.');
        await loadDashboardData();
        await loadAdminData();
      }
    );
  });

  // Transaction modal events
  $('tx-dialog-close').addEventListener('click', function () { $('tx-dialog').close(); });
  $('tx-cancel-btn').addEventListener('click', function () { $('tx-dialog').close(); });
  $('tx-type-expense').addEventListener('change', function () {
    populateTxCategoryOptions('EXPENSE', $('tx-category').value);
    $('inline-cat-type').value = 'EXPENSE';
  });
  $('tx-type-deposit').addEventListener('change', function () {
    populateTxCategoryOptions('DEPOSIT', $('tx-category').value);
    $('inline-cat-type').value = 'DEPOSIT';
  });

  // Inline quick-create category inside transaction modal
  $('tx-inline-cat-toggle').addEventListener('click', function () {
    const panel = $('tx-inline-cat-panel');
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
      $('inline-cat-type').value = getTxModalType();
      $('inline-cat-error').hidden = true;
      $('inline-cat-name').value = '';
      $('inline-cat-name').focus();
    }
  });
  $('inline-cat-cancel').addEventListener('click', function () {
    $('tx-inline-cat-panel').hidden = true;
  });
  $('inline-cat-save').addEventListener('click', async function () {
    const errEl = $('inline-cat-error');
    errEl.hidden = true;
    await withSubmitLock($('inline-cat-save'), 'Saving…', async function () {
      try {
        const res = await api('/api/categories', {
          method: 'POST',
          body: {
            name: $('inline-cat-name').value,
            type: $('inline-cat-type').value
          }
        });
        state.categories.push(res.category);
        populateTxCategoryOptions(getTxModalType(), res.category.id);
        $('tx-inline-cat-panel').hidden = true;
        announce('Category "' + res.category.name + '" created and selected.');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });
  });

  $('tx-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    clearTxErrors();

    const rawAmount = $('tx-amount').validity && $('tx-amount').validity.badInput
      ? 'invalid'
      : $('tx-amount').value;

    const payload = {
      type: getTxModalType(),
      eventId: $('tx-event').value,
      categoryId: $('tx-category').value,
      amount: rawAmount,
      date: $('tx-date').value,
      details: $('tx-details').value,
      referenceNote: $('tx-reference').value
    };

    const validation = core.validateLedgerTransaction(payload);
    if (!validation.valid) {
      setFieldError('tx-event-error', 'tx-event', validation.errors.eventId || '');
      setFieldError('tx-category-error', 'tx-category', validation.errors.categoryId || '');
      setFieldError('tx-amount-error', 'tx-amount', validation.errors.amount || '');
      setFieldError('tx-date-error', 'tx-date', validation.errors.date || '');
      setFieldError('tx-details-error', 'tx-details', validation.errors.details || '');
      setFieldError('tx-reference-error', 'tx-reference', validation.errors.referenceNote || '');
      return;
    }

    await withSubmitLock($('tx-submit-btn'), 'Saving…', async function () {
      try {
        if (state.editingTxId) {
          await api('/api/transactions/' + encodeURIComponent(state.editingTxId), {
            method: 'PATCH',
            body: payload
          });
          announce('Transaction updated and balances recalculated.');
        } else {
          await api('/api/transactions', {
            method: 'POST',
            body: payload
          });
          state.showEventCreatedBanner = false;
          announce((payload.type === 'DEPOSIT' ? 'Deposit' : 'Expense') + ' recorded.');
        }
        $('tx-dialog').close();
        await refreshCurrentView();
      } catch (err) {
        if (err.fields) {
          setFieldError('tx-event-error', 'tx-event', err.fields.eventId || '');
          setFieldError('tx-category-error', 'tx-category', err.fields.categoryId || '');
          setFieldError('tx-amount-error', 'tx-amount', err.fields.amount || '');
          setFieldError('tx-date-error', 'tx-date', err.fields.date || '');
          setFieldError('tx-details-error', 'tx-details', err.fields.details || '');
          setFieldError('tx-reference-error', 'tx-reference', err.fields.referenceNote || '');
        }
        $('tx-form-global-error').textContent = err.message;
        $('tx-form-global-error').hidden = false;
      }
    });
  });

  // Event modal events
  $('event-dialog-close').addEventListener('click', function () { $('event-dialog').close(); });
  $('event-cancel-btn').addEventListener('click', function () { $('event-dialog').close(); });
  $('event-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    clearEventErrors();

    const payload = {
      name: $('event-name').value,
      description: $('event-desc').value,
      targetBudget: $('event-budget').value,
      status: $('event-status').value,
      startDate: $('event-start').value,
      endDate: $('event-end').value
    };

    const validation = core.validateEvent(payload);
    if (!validation.valid) {
      setFieldError('event-name-error', 'event-name', validation.errors.name || '');
      setFieldError('event-desc-error', 'event-desc', validation.errors.description || '');
      setFieldError('event-budget-error', 'event-budget', validation.errors.targetBudget || '');
      setFieldError('event-start-error', 'event-start', validation.errors.startDate || '');
      setFieldError('event-end-error', 'event-end', validation.errors.endDate || '');
      return;
    }

    await withSubmitLock($('event-submit-btn'), 'Saving…', async function () {
      try {
        if (state.editingEventId) {
          await api('/api/events/' + encodeURIComponent(state.editingEventId), {
            method: 'PATCH',
            body: payload
          });
          $('event-dialog').close();
          announce('Event updated.');
          await refreshCurrentView();
        } else {
          const res = await api('/api/events', {
            method: 'POST',
            body: payload
          });
          $('event-dialog').close();
          await loadDashboardData();
          // Smooth post-creation flow: redirect directly into the new Event Detail Ledger
          await openEventDetail(res.event.id, true);
          announce('Event "' + res.event.name + '" created.');
        }
      } catch (err) {
        if (err.fields) {
          setFieldError('event-name-error', 'event-name', err.fields.name || '');
          setFieldError('event-desc-error', 'event-desc', err.fields.description || '');
          setFieldError('event-budget-error', 'event-budget', err.fields.targetBudget || '');
        }
        $('event-form-global-error').textContent = err.message;
        $('event-form-global-error').hidden = false;
      }
    });
  });

  // Category modal events
  $('cat-dialog-close').addEventListener('click', function () { $('category-dialog').close(); });
  $('cat-cancel-btn').addEventListener('click', function () { $('category-dialog').close(); });
  $('cat-color').addEventListener('input', updateSelectedSwatch);
  $('category-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    $('cat-form-global-error').hidden = true;
    setFieldError('cat-name-error', 'cat-name', '');

    const payload = {
      name: $('cat-name').value,
      type: $('cat-type').value,
      color: $('cat-color').value
    };

    const validation = core.validateCategory(payload);
    if (!validation.valid) {
      setFieldError('cat-name-error', 'cat-name', validation.errors.name || '');
      return;
    }

    await withSubmitLock($('cat-submit-btn'), 'Saving…', async function () {
      try {
        if (state.editingCategoryId) {
          await api('/api/categories/' + encodeURIComponent(state.editingCategoryId), {
            method: 'PATCH',
            body: payload
          });
          announce('Category updated.');
        } else {
          await api('/api/categories', {
            method: 'POST',
            body: payload
          });
          announce('Category created.');
        }
        $('category-dialog').close();
        await loadDashboardData();
        renderCategoriesView();
      } catch (err) {
        if (err.fields && err.fields.name) {
          setFieldError('cat-name-error', 'cat-name', err.fields.name);
        }
        $('cat-form-global-error').textContent = err.message;
        $('cat-form-global-error').hidden = false;
      }
    });
  });

  // Confirmation modal events
  $('confirm-dialog-close').addEventListener('click', closeConfirm);
  $('confirm-cancel-btn').addEventListener('click', closeConfirm);
  $('confirm-ok-btn').addEventListener('click', async function () {
    const fn = state.pendingConfirm;
    closeConfirm();
    if (fn) {
      try {
        await fn();
      } catch (err) {
        showGlobalError(err.message);
      }
    }
  });

  init();
})();
