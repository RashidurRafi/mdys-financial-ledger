(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FinanceCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORAGE_KEY = 'mdys_finance_tracker_v1';
  const MAX_CATEGORY_LENGTH = 50;
  const MAX_DESCRIPTION_LENGTH = 160;
  const MAX_EVENT_NAME_LENGTH = 100;
  const MAX_EVENT_DESCRIPTION_LENGTH = 500;
  const MAX_DETAILS_LENGTH = 1000;
  const MAX_REFERENCE_LENGTH = 120;
  const MAX_AMOUNT_CENTS = 99999999999; // BDT999,999,999.99

  const CATEGORY_TYPES = Object.freeze(['DEPOSIT', 'EXPENSE', 'BOTH']);
  const TX_TYPES = Object.freeze(['DEPOSIT', 'EXPENSE']);
  const EVENT_STATUSES = Object.freeze(['ACTIVE', 'CLOSED']);
  const USER_ROLES = Object.freeze(['ADMIN', 'CONTRIBUTOR', 'VIEWER']);

  const CATEGORY_COLORS = Object.freeze([
    '#0f766e',
    '#047857',
    '#0284c7',
    '#0369a1',
    '#7c3aed',
    '#be185d',
    '#be123c',
    '#c2410c',
    '#b45309',
    '#475569'
  ]);

  // Retained for backward-compatible pure helper tests & legacy import mapping
  const CATEGORIES = Object.freeze({
    income: Object.freeze([
      'Salary',
      'Freelance',
      'Business',
      'Investment',
      'Bonus',
      'Gift',
      'Refund',
      'Other'
    ]),
    expense: Object.freeze([
      'Housing',
      'Food & Dining',
      'Transportation',
      'Utilities',
      'Healthcare',
      'Shopping',
      'Entertainment',
      'Education',
      'Subscriptions',
      'Travel',
      'Other'
    ])
  });

  const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
  const MONTH_PATTERN = /^(\d{4})-(\d{2})$/;
  const AMOUNT_PATTERN = /^(?:\d+|\d*\.\d+)$/;
  const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

  const currencyFormatter = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'BDT',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

  const numberFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

  const monthFormatter = new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
  });

  const shortDateFormatter = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  });

  function isValidDateString(value) {
    if (typeof value !== 'string') return false;
    const match = DATE_PATTERN.exec(value.trim());
    if (!match) return false;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);

    if (year < 1900 || year > 2100) return false;
    if (month < 1 || month > 12) return false;
    if (day < 1 || day > 31) return false;

    const date = new Date(Date.UTC(year, month - 1, day));
    return (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    );
  }

  function isValidMonthString(value) {
    if (typeof value !== 'string') return false;
    const match = MONTH_PATTERN.exec(value.trim());
    if (!match) return false;

    const year = Number(match[1]);
    const month = Number(match[2]);
    return year >= 1900 && year <= 2100 && month >= 1 && month <= 12;
  }

  function getCurrentMonth(now) {
    const date = now instanceof Date ? now : new Date();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    return year + '-' + month;
  }

  function getTodayDateString(now) {
    const date = now instanceof Date ? now : new Date();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return year + '-' + month + '-' + day;
  }

  function getMonthFromDate(dateStr) {
    if (typeof dateStr !== 'string' || dateStr.length < 7) return '';
    const candidate = dateStr.slice(0, 7);
    return isValidMonthString(candidate) ? candidate : '';
  }

  function shiftMonth(monthStr, delta) {
    if (!isValidMonthString(monthStr)) return getCurrentMonth();
    const parts = monthStr.split('-');
    const year = Number(parts[0]);
    const month = Number(parts[1]);
    const date = new Date(Date.UTC(year, month - 1 + delta, 1));
    const nextYear = date.getUTCFullYear();
    const nextMonth = String(date.getUTCMonth() + 1).padStart(2, '0');
    return nextYear + '-' + nextMonth;
  }

  function getDefaultDateForMonth(monthStr, now) {
    if (!isValidMonthString(monthStr)) return getTodayDateString(now);
    const currentMonth = getCurrentMonth(now);
    if (monthStr === currentMonth) return getTodayDateString(now);
    return monthStr + '-01';
  }

  function formatMonthLabel(monthStr) {
    if (!isValidMonthString(monthStr)) return 'Selected month';
    const parts = monthStr.split('-');
    const date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, 1));
    return monthFormatter.format(date);
  }

  function formatDisplayDate(dateStr) {
    if (!isValidDateString(dateStr)) return dateStr || '';
    const parts = dateStr.split('-');
    const date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
    return shortDateFormatter.format(date);
  }

  function formatDateTime(isoStr) {
    if (!isoStr) return '';
    const date = new Date(isoStr);
    if (Number.isNaN(date.getTime())) return isoStr;
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });
  }

  function amountToCents(amount) {
    const num = typeof amount === 'string' ? Number(amount.trim()) : Number(amount);
    if (!Number.isFinite(num)) return NaN;
    return Math.round(num * 100);
  }

  function parsePositiveAmount(rawInput, label) {
    const fieldLabel = label || 'Amount';
    const raw = rawInput === null || rawInput === undefined ? '' : String(rawInput).trim();
    if (!raw) {
      return { valid: false, error: fieldLabel + ' is required.' };
    }
    if (!AMOUNT_PATTERN.test(raw)) {
      return { valid: false, error: 'Enter a positive number (for example, 45.50).' };
    }
    const parsed = Number(raw);
    const decimalPart = raw.split('.')[1];
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return { valid: false, error: fieldLabel + ' must be greater than zero.' };
    }
    if (decimalPart && decimalPart.length > 2) {
      return { valid: false, error: 'Use up to 2 decimal places.' };
    }
    const cents = amountToCents(raw);
    if (!Number.isFinite(cents) || cents <= 0) {
      return { valid: false, error: fieldLabel + ' must be greater than zero.' };
    }
    if (cents > MAX_AMOUNT_CENTS) {
      return { valid: false, error: fieldLabel + ' is too large.' };
    }
    return { valid: true, cents: cents, amount: cents / 100 };
  }

  function parseOptionalBudget(rawInput) {
    const raw = rawInput === null || rawInput === undefined ? '' : String(rawInput).trim();
    if (!raw) {
      return { valid: true, cents: null };
    }
    if (!AMOUNT_PATTERN.test(raw)) {
      return { valid: false, error: 'Target budget must be a non-negative number.' };
    }
    const parsed = Number(raw);
    const decimalPart = raw.split('.')[1];
    if (!Number.isFinite(parsed) || parsed < 0) {
      return { valid: false, error: 'Target budget cannot be negative.' };
    }
    if (decimalPart && decimalPart.length > 2) {
      return { valid: false, error: 'Use up to 2 decimal places.' };
    }
    const cents = amountToCents(raw);
    if (!Number.isFinite(cents) || cents < 0 || cents > MAX_AMOUNT_CENTS) {
      return { valid: false, error: 'Enter a valid target budget.' };
    }
    return { valid: true, cents: cents };
  }

 function formatCurrency(amount) {
  const num = Number(amount);
  const safe = Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : 0;
  const sign = safe < 0 ? '-' : '';
  return sign + '৳' + numberFormatter.format(Math.abs(safe));
}

  function formatCents(cents) {
    const safeCents = Number.isFinite(Number(cents)) ? Number(cents) : 0;
    return formatCurrency(safeCents / 100);
  }

  function formatSignedCurrency(amount, type) {
    const formatted = formatCurrency(Math.abs(Number(amount) || 0));
    if (type === 'income' || type === 'DEPOSIT') return '+' + formatted;
    if (type === 'expense' || type === 'EXPENSE') return '-' + formatted;
    if (Number(amount) > 0) return '+' + formatted;
    if (Number(amount) < 0) return '-' + formatted;
    return formatted;
  }

  function formatSignedCents(cents, type) {
    return formatSignedCurrency((Number(cents) || 0) / 100, type);
  }

  function getCategoriesForType(type) {
    return type === 'income' ? CATEGORIES.income : CATEGORIES.expense;
  }

  // New v2 ledger validators
  function validateEvent(input) {
    const data = input && typeof input === 'object' ? input : {};
    const errors = {};

    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name) {
      errors.name = 'Event name is required.';
    } else if (name.length > MAX_EVENT_NAME_LENGTH) {
      errors.name = 'Event name must be ' + MAX_EVENT_NAME_LENGTH + ' characters or fewer.';
    }

    const description = typeof data.description === 'string' ? data.description.trim() : '';
    if (description.length > MAX_EVENT_DESCRIPTION_LENGTH) {
      errors.description = 'Description must be ' + MAX_EVENT_DESCRIPTION_LENGTH + ' characters or fewer.';
    }

    const budgetInput = data.targetBudget !== undefined ? data.targetBudget : data.target_budget;
    const budgetResult = parseOptionalBudget(budgetInput);
    if (!budgetResult.valid) {
      errors.targetBudget = budgetResult.error;
    }

    const rawStatus = data.status === undefined || data.status === '' ? 'ACTIVE' : String(data.status).trim().toUpperCase();
    if (EVENT_STATUSES.indexOf(rawStatus) === -1) {
      errors.status = 'Status must be ACTIVE or CLOSED.';
    }

    const startDate = typeof (data.startDate !== undefined ? data.startDate : data.start_date) === 'string'
      ? String(data.startDate !== undefined ? data.startDate : data.start_date).trim()
      : '';
    const endDate = typeof (data.endDate !== undefined ? data.endDate : data.end_date) === 'string'
      ? String(data.endDate !== undefined ? data.endDate : data.end_date).trim()
      : '';

    if (startDate && !isValidDateString(startDate)) {
      errors.startDate = 'Enter a valid start date.';
    }
    if (endDate && !isValidDateString(endDate)) {
      errors.endDate = 'Enter a valid end date.';
    }
    if (startDate && endDate && isValidDateString(startDate) && isValidDateString(endDate) && endDate < startDate) {
      errors.endDate = 'End date cannot be before start date.';
    }

    if (Object.keys(errors).length > 0) {
      return { valid: false, errors: errors };
    }

    return {
      valid: true,
      errors: {},
      value: {
        name: name,
        description: description,
        targetBudgetCents: budgetResult.cents,
        status: rawStatus,
        startDate: startDate || null,
        endDate: endDate || null
      }
    };
  }

  function validateCategory(input) {
    const data = input && typeof input === 'object' ? input : {};
    const errors = {};

    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name) {
      errors.name = 'Category name is required.';
    } else if (name.length > MAX_CATEGORY_LENGTH) {
      errors.name = 'Category name must be ' + MAX_CATEGORY_LENGTH + ' characters or fewer.';
    }

    const type = typeof data.type === 'string' ? data.type.trim().toUpperCase() : '';
    if (CATEGORY_TYPES.indexOf(type) === -1) {
      errors.type = 'Choose DEPOSIT, EXPENSE, or BOTH.';
    }

    let color = typeof data.color === 'string' ? data.color.trim() : '';
    if (!color) {
      color = type === 'DEPOSIT' ? '#047857' : type === 'EXPENSE' ? '#be123c' : '#475569';
    } else if (!HEX_COLOR_PATTERN.test(color)) {
      errors.color = 'Choose a valid hex color (e.g., #0f766e).';
    }

    if (Object.keys(errors).length > 0) {
      return { valid: false, errors: errors };
    }

    return {
      valid: true,
      errors: {},
      value: {
        name: name,
        type: type,
        color: color.toLowerCase()
      }
    };
  }

  function validateLedgerTransaction(input) {
    const data = input && typeof input === 'object' ? input : {};
    const errors = {};

    const type = typeof data.type === 'string' ? data.type.trim().toUpperCase() : '';
    if (TX_TYPES.indexOf(type) === -1) {
      errors.type = 'Choose either Deposit or Expense.';
    }

    const eventId = typeof (data.eventId !== undefined ? data.eventId : data.event_id) === 'string'
      ? String(data.eventId !== undefined ? data.eventId : data.event_id).trim()
      : '';
    if (!eventId) {
      errors.eventId = 'Select an event.';
    }

    const categoryId = typeof (data.categoryId !== undefined ? data.categoryId : data.category_id) === 'string'
      ? String(data.categoryId !== undefined ? data.categoryId : data.category_id).trim()
      : '';
    if (!categoryId) {
      errors.categoryId = 'Select a category.';
    }

    const amountResult = parsePositiveAmount(data.amount, 'Amount');
    if (!amountResult.valid) {
      errors.amount = amountResult.error;
    }

    const details = typeof data.details === 'string' ? data.details.trim() : '';
    if (!details) {
      errors.details = 'Transaction details are required.';
    } else if (details.length > MAX_DETAILS_LENGTH) {
      errors.details = 'Details must be ' + MAX_DETAILS_LENGTH + ' characters or fewer.';
    }

    const date = typeof data.date === 'string' ? data.date.trim() : '';
    if (!date) {
      errors.date = 'Date is required.';
    } else if (!isValidDateString(date)) {
      errors.date = 'Enter a valid date.';
    }

    const referenceNoteRaw = data.referenceNote !== undefined ? data.referenceNote : data.reference_note;
    const referenceNote = typeof referenceNoteRaw === 'string' ? referenceNoteRaw.trim() : '';
    if (referenceNote.length > MAX_REFERENCE_LENGTH) {
      errors.referenceNote = 'Reference note must be ' + MAX_REFERENCE_LENGTH + ' characters or fewer.';
    }

    if (Object.keys(errors).length > 0) {
      return { valid: false, errors: errors };
    }

    return {
      valid: true,
      errors: {},
      value: {
        type: type,
        eventId: eventId,
        categoryId: categoryId,
        amountCents: amountResult.cents,
        amount: amountResult.amount,
        details: details,
        date: date,
        referenceNote: referenceNote
      }
    };
  }

  function escapeCsvCell(value) {
    let str = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(str)) {
      str = "'" + str;
    }
    if (/[",\r\n]/.test(str)) {
      str = '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function buildTransactionsCsv(transactions) {
    const headers = [
      'Date',
      'Event',
      'Type',
      'Category',
      'Amount (BDT)',
      'Signed Impact (BDT)',
      'Details',
      'Reference / Receipt Note',
      'Added By',
      'Created At'
    ];
    const lines = [headers.map(escapeCsvCell).join(',')];
    const list = Array.isArray(transactions) ? transactions : [];

    for (let i = 0; i < list.length; i += 1) {
      const tx = list[i];
      const amountNum = (Number(tx.amountCents !== undefined ? tx.amountCents : amountToCents(tx.amount)) || 0) / 100;
      const signed = tx.type === 'EXPENSE' ? -amountNum : amountNum;
      const row = [
        tx.date || '',
        tx.eventName || '',
        tx.type || '',
        tx.categoryName || '',
        amountNum.toFixed(2),
        signed.toFixed(2),
        tx.details || '',
        tx.referenceNote || '',
        tx.createdByName || '',
        tx.createdAt || ''
      ];
      lines.push(row.map(escapeCsvCell).join(','));
    }

    return lines.join('\r\n') + '\r\n';
  }

  // Legacy v1 validation & helpers (kept for backward compatibility & existing tests)
  function validateTransaction(input) {
    const data = input && typeof input === 'object' ? input : {};
    const errors = {};

    const type = typeof data.type === 'string' ? data.type.trim().toLowerCase() : '';
    if (type !== 'income' && type !== 'expense') {
      errors.type = 'Choose either Income or Expense.';
    }

    const date = typeof data.date === 'string' ? data.date.trim() : '';
    if (!date) {
      errors.date = 'Date is required.';
    } else if (!isValidDateString(date)) {
      errors.date = 'Enter a valid date.';
    }

    const amountResult = parsePositiveAmount(data.amount, 'Amount');
    if (!amountResult.valid) {
      errors.amount = amountResult.error;
    }

    const category = typeof data.category === 'string' ? data.category.trim() : '';
    if (!category) {
      errors.category = 'Category is required.';
    } else if (category.length > MAX_CATEGORY_LENGTH) {
      errors.category = 'Category must be ' + MAX_CATEGORY_LENGTH + ' characters or fewer.';
    }

    const description = typeof data.description === 'string' ? data.description.trim() : '';
    if (description.length > MAX_DESCRIPTION_LENGTH) {
      errors.description = 'Description must be ' + MAX_DESCRIPTION_LENGTH + ' characters or fewer.';
    }

    if (Object.keys(errors).length > 0) {
      return { valid: false, errors: errors };
    }

    return {
      valid: true,
      errors: {},
      value: {
        type: type,
        date: date,
        amount: amountResult.amount,
        category: category,
        description: description
      }
    };
  }

  function generateId() {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    return 'tx_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  }

  function createTransaction(input, existingId, existingCreatedAt) {
    const result = validateTransaction(input);
    if (!result.valid) {
      return result;
    }
    const nowIso = new Date().toISOString();
    return {
      valid: true,
      errors: {},
      transaction: {
        id: existingId || generateId(),
        type: result.value.type,
        date: result.value.date,
        amount: result.value.amount,
        category: result.value.category,
        description: result.value.description,
        createdAt: existingCreatedAt || nowIso,
        updatedAt: nowIso
      }
    };
  }

  function normalizeStoredTransaction(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.id !== 'string' || !raw.id.trim()) return null;

    const result = validateTransaction({
      type: raw.type,
      date: raw.date,
      amount: raw.amount,
      category: raw.category,
      description: raw.description
    });

    if (!result.valid) return null;

    return {
      id: raw.id.trim(),
      type: result.value.type,
      date: result.value.date,
      amount: result.value.amount,
      category: result.value.category,
      description: result.value.description,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : ''
    };
  }

  function loadTransactions(storage) {
    if (!storage || typeof storage.getItem !== 'function') {
      return { transactions: [], error: 'Browser storage is unavailable. Changes will only last until you refresh.' };
    }

    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) {
        return { transactions: [], error: null };
      }

      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return { transactions: [], error: 'Saved data could not be read and was reset for this view.' };
      }

      const transactions = [];
      for (let i = 0; i < parsed.length; i += 1) {
        const normalized = normalizeStoredTransaction(parsed[i]);
        if (normalized) {
          transactions.push(normalized);
        }
      }

      return { transactions: transactions, error: null };
    } catch (_err) {
      return { transactions: [], error: 'Could not load saved transactions from browser storage.' };
    }
  }

  function saveTransactions(storage, transactions) {
    if (!storage || typeof storage.setItem !== 'function') {
      return { ok: false, error: 'Browser storage is unavailable. Changes cannot be saved permanently.' };
    }

    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(transactions));
      return { ok: true, error: null };
    } catch (_err) {
      return { ok: false, error: 'Could not save transactions. Your browser storage may be full or disabled.' };
    }
  }

  function compareTransactionsDesc(a, b) {
    if (a.date !== b.date) {
      return a.date > b.date ? -1 : 1;
    }
    if ((a.createdAt || '') !== (b.createdAt || '')) {
      return (a.createdAt || '') > (b.createdAt || '') ? -1 : 1;
    }
    if (a.id !== b.id) {
      return a.id > b.id ? -1 : 1;
    }
    return 0;
  }

  function filterTransactions(transactions, filters) {
    const list = Array.isArray(transactions) ? transactions : [];
    const options = filters && typeof filters === 'object' ? filters : {};
    const monthFilter = options.month || 'all';
    const typeFilter = options.type || 'all';

    return list
      .filter(function (tx) {
        if (monthFilter !== 'all' && getMonthFromDate(tx.date) !== monthFilter) {
          return false;
        }
        if (typeFilter !== 'all' && tx.type !== typeFilter) {
          return false;
        }
        return true;
      })
      .slice()
      .sort(compareTransactionsDesc);
  }

  function getAvailableMonths(transactions, selectedMonth) {
    const monthSet = new Set();
    if (isValidMonthString(selectedMonth)) {
      monthSet.add(selectedMonth);
    }
    const list = Array.isArray(transactions) ? transactions : [];
    for (let i = 0; i < list.length; i += 1) {
      const m = getMonthFromDate(list[i].date);
      if (m) monthSet.add(m);
    }
    return Array.from(monthSet).sort(function (a, b) {
      return a > b ? -1 : a < b ? 1 : 0;
    });
  }

  function computeMonthlySummary(transactions, monthStr) {
    const list = Array.isArray(transactions) ? transactions : [];
    let incomeCents = 0;
    let expenseCents = 0;
    let incomeCount = 0;
    let expenseCount = 0;

    for (let i = 0; i < list.length; i += 1) {
      const tx = list[i];
      if (!tx || getMonthFromDate(tx.date) !== monthStr) continue;
      const cents = amountToCents(tx.amount);
      if (!Number.isFinite(cents) || cents <= 0) continue;

      if (tx.type === 'income') {
        incomeCents += cents;
        incomeCount += 1;
      } else if (tx.type === 'expense') {
        expenseCents += cents;
        expenseCount += 1;
      }
    }

    const balanceCents = incomeCents - expenseCents;
    return {
      month: monthStr,
      incomeCents: incomeCents,
      expenseCents: expenseCents,
      balanceCents: balanceCents,
      income: incomeCents / 100,
      expenses: expenseCents / 100,
      balance: balanceCents / 100,
      incomeCount: incomeCount,
      expenseCount: expenseCount,
      count: incomeCount + expenseCount
    };
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    CATEGORIES: CATEGORIES,
    CATEGORY_TYPES: CATEGORY_TYPES,
    TX_TYPES: TX_TYPES,
    EVENT_STATUSES: EVENT_STATUSES,
    USER_ROLES: USER_ROLES,
    CATEGORY_COLORS: CATEGORY_COLORS,
    MAX_CATEGORY_LENGTH: MAX_CATEGORY_LENGTH,
    MAX_DESCRIPTION_LENGTH: MAX_DESCRIPTION_LENGTH,
    MAX_EVENT_NAME_LENGTH: MAX_EVENT_NAME_LENGTH,
    MAX_EVENT_DESCRIPTION_LENGTH: MAX_EVENT_DESCRIPTION_LENGTH,
    MAX_DETAILS_LENGTH: MAX_DETAILS_LENGTH,
    MAX_REFERENCE_LENGTH: MAX_REFERENCE_LENGTH,
    isValidDateString: isValidDateString,
    isValidMonthString: isValidMonthString,
    getCurrentMonth: getCurrentMonth,
    getTodayDateString: getTodayDateString,
    getMonthFromDate: getMonthFromDate,
    shiftMonth: shiftMonth,
    getDefaultDateForMonth: getDefaultDateForMonth,
    formatMonthLabel: formatMonthLabel,
    formatDisplayDate: formatDisplayDate,
    formatDateTime: formatDateTime,
    amountToCents: amountToCents,
    parsePositiveAmount: parsePositiveAmount,
    parseOptionalBudget: parseOptionalBudget,
    formatCurrency: formatCurrency,
    formatCents: formatCents,
    formatSignedCurrency: formatSignedCurrency,
    formatSignedCents: formatSignedCents,
    getCategoriesForType: getCategoriesForType,
    validateEvent: validateEvent,
    validateCategory: validateCategory,
    validateLedgerTransaction: validateLedgerTransaction,
    escapeCsvCell: escapeCsvCell,
    buildTransactionsCsv: buildTransactionsCsv,
    validateTransaction: validateTransaction,
    createTransaction: createTransaction,
    normalizeStoredTransaction: normalizeStoredTransaction,
    loadTransactions: loadTransactions,
    saveTransactions: saveTransactions,
    filterTransactions: filterTransactions,
    getAvailableMonths: getAvailableMonths,
    computeMonthlySummary: computeMonthlySummary
  };
});
