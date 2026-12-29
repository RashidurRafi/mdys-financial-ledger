'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/shared/finance.js');

function createMockStorage(initialMap) {
  const map = new Map(Object.entries(initialMap || {}));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    }
  };
}

test('isValidDateString accepts valid calendar dates and rejects invalid ones', () => {
  assert.equal(core.isValidDateString('2026-12-28'), true);
  assert.equal(core.isValidDateString('2024-02-29'), true);
  assert.equal(core.isValidDateString('2025-02-29'), false);
  assert.equal(core.isValidDateString('2026-04-31'), false);
  assert.equal(core.isValidDateString('2026-13-01'), false);
  assert.equal(core.isValidDateString('28-12-2026'), false);
  assert.equal(core.isValidDateString(''), false);
});

test('shiftMonth handles year boundaries correctly', () => {
  assert.equal(core.shiftMonth('2026-01', -1), '2025-12');
  assert.equal(core.shiftMonth('2026-12', 1), '2027-01');
  assert.equal(core.shiftMonth('2026-06', 2), '2026-08');
  assert.equal(core.shiftMonth('2026-06', -2), '2026-04');
});

test('validateTransaction validates required fields, positive amounts, and lengths', () => {
  const validIncome = core.validateTransaction({
    type: 'income',
    date: '2026-12-01',
    amount: '2500.50',
    category: 'Salary',
    description: '  December payroll  '
  });
  assert.equal(validIncome.valid, true);
  assert.equal(validIncome.value.amount, 2500.5);
  assert.equal(validIncome.value.description, 'December payroll');

  const validNoDesc = core.validateTransaction({
    type: 'expense',
    date: '2026-12-05',
    amount: 19.99,
    category: 'Food & Dining'
  });
  assert.equal(validNoDesc.valid, true);
  assert.equal(validNoDesc.value.description, '');

  const missing = core.validateTransaction({});
  assert.equal(missing.valid, false);
  assert.ok(missing.errors.type);
  assert.ok(missing.errors.date);
  assert.ok(missing.errors.amount);
  assert.ok(missing.errors.category);

  const zeroAmount = core.validateTransaction({
    type: 'expense',
    date: '2026-12-05',
    amount: '0',
    category: 'Other'
  });
  assert.equal(zeroAmount.valid, false);
  assert.ok(zeroAmount.errors.amount);

  const negativeAmount = core.validateTransaction({
    type: 'expense',
    date: '2026-12-05',
    amount: '-12.34',
    category: 'Other'
  });
  assert.equal(negativeAmount.valid, false);
  assert.ok(negativeAmount.errors.amount);

  const tooManyDecimals = core.validateTransaction({
    type: 'expense',
    date: '2026-12-05',
    amount: '12.345',
    category: 'Other'
  });
  assert.equal(tooManyDecimals.valid, false);
  assert.ok(tooManyDecimals.errors.amount);

  const tooLongDesc = core.validateTransaction({
    type: 'expense',
    date: '2026-12-05',
    amount: '10',
    category: 'Other',
    description: 'a'.repeat(core.MAX_DESCRIPTION_LENGTH + 1)
  });
  assert.equal(tooLongDesc.valid, false);
  assert.ok(tooLongDesc.errors.description);
});

test('createTransaction preserves existing id and createdAt when editing', () => {
  const created = core.createTransaction({
    type: 'expense',
    date: '2026-12-10',
    amount: '42.00',
    category: 'Shopping',
    description: 'Books'
  });
  assert.equal(created.valid, true);
  assert.ok(created.transaction.id);

  const edited = core.createTransaction(
    {
      type: 'expense',
      date: '2026-12-11',
      amount: '45.50',
      category: 'Education',
      description: 'Updated books'
    },
    created.transaction.id,
    created.transaction.createdAt
  );
  assert.equal(edited.valid, true);
  assert.equal(edited.transaction.id, created.transaction.id);
  assert.equal(edited.transaction.createdAt, created.transaction.createdAt);
  assert.equal(edited.transaction.amount, 45.5);
  assert.equal(edited.transaction.category, 'Education');
});

test('computeMonthlySummary uses integer cents and filters by month', () => {
  const transactions = [
    { id: '1', type: 'income', date: '2026-12-01', amount: 0.1, category: 'Other' },
    { id: '2', type: 'income', date: '2026-12-02', amount: 0.2, category: 'Other' },
    { id: '3', type: 'expense', date: '2026-12-03', amount: 0.15, category: 'Other' },
    { id: '4', type: 'income', date: '2026-11-28', amount: 5000, category: 'Salary' },
    { id: '5', type: 'expense', date: '2026-11-29', amount: 2000, category: 'Housing' }
  ];

  const dec = core.computeMonthlySummary(transactions, '2026-12');
  assert.equal(dec.incomeCents, 30);
  assert.equal(dec.expenseCents, 15);
  assert.equal(dec.balanceCents, 15);
  assert.equal(dec.income, 0.3);
  assert.equal(dec.expenses, 0.15);
  assert.equal(dec.balance, 0.15);
  assert.equal(dec.incomeCount, 2);
  assert.equal(dec.expenseCount, 1);

  const nov = core.computeMonthlySummary(transactions, '2026-11');
  assert.equal(nov.income, 5000);
  assert.equal(nov.expenses, 2000);
  assert.equal(nov.balance, 3000);

  const oct = core.computeMonthlySummary(transactions, '2026-10');
  assert.equal(oct.income, 0);
  assert.equal(oct.expenses, 0);
  assert.equal(oct.balance, 0);
  assert.equal(oct.count, 0);
});

test('filterTransactions filters by month and type and sorts newest first', () => {
  const transactions = [
    { id: 'a', type: 'income', date: '2026-12-01', amount: 100, category: 'Gift', createdAt: '2026-12-01T10:00:00Z' },
    { id: 'b', type: 'expense', date: '2026-12-10', amount: 25, category: 'Food & Dining', createdAt: '2026-12-10T08:00:00Z' },
    { id: 'c', type: 'expense', date: '2026-12-10', amount: 50, category: 'Shopping', createdAt: '2026-12-10T12:00:00Z' },
    { id: 'd', type: 'expense', date: '2026-11-15', amount: 75, category: 'Utilities', createdAt: '2026-11-15T09:00:00Z' }
  ];

  const decAll = core.filterTransactions(transactions, { month: '2026-12', type: 'all' });
  assert.deepEqual(decAll.map((t) => t.id), ['c', 'b', 'a']);

  const decExpenses = core.filterTransactions(transactions, { month: '2026-12', type: 'expense' });
  assert.deepEqual(decExpenses.map((t) => t.id), ['c', 'b']);

  const allIncome = core.filterTransactions(transactions, { month: 'all', type: 'income' });
  assert.deepEqual(allIncome.map((t) => t.id), ['a']);
});

test('getAvailableMonths includes selected month and sorts descending', () => {
  const transactions = [
    { id: '1', type: 'income', date: '2026-09-12', amount: 100, category: 'Gift' },
    { id: '2', type: 'expense', date: '2026-11-04', amount: 20, category: 'Other' },
    { id: '3', type: 'expense', date: '2026-11-19', amount: 30, category: 'Other' }
  ];
  assert.deepEqual(core.getAvailableMonths(transactions, '2026-12'), [
    '2026-12',
    '2026-11',
    '2026-09'
  ]);
});

test('loadTransactions and saveTransactions persist safely and skip invalid items', () => {
  const storage = createMockStorage();
  const sample = [
    { id: 'tx1', type: 'income', date: '2026-12-01', amount: 1200, category: 'Salary', description: 'Pay', createdAt: '2026-12-01T00:00:00Z' }
  ];

  const saveResult = core.saveTransactions(storage, sample);
  assert.equal(saveResult.ok, true);
  assert.equal(saveResult.error, null);

  const loaded = core.loadTransactions(storage);
  assert.equal(loaded.error, null);
  assert.equal(loaded.transactions.length, 1);
  assert.equal(loaded.transactions[0].id, 'tx1');

  const mixedStorage = createMockStorage({
    [core.STORAGE_KEY]: JSON.stringify([
      sample[0],
      { id: 'bad1', type: 'expense', date: '2026-02-30', amount: 10, category: 'Other' },
      { id: 'bad2', type: 'expense', date: '2026-12-02', amount: -5, category: 'Other' }
    ])
  });
  const mixedLoaded = core.loadTransactions(mixedStorage);
  assert.equal(mixedLoaded.transactions.length, 1);
  assert.equal(mixedLoaded.transactions[0].id, 'tx1');

  const brokenStorage = createMockStorage({ [core.STORAGE_KEY]: '{not-json' });
  const brokenLoaded = core.loadTransactions(brokenStorage);
  assert.equal(brokenLoaded.transactions.length, 0);
  assert.ok(brokenLoaded.error);

  const throwingStorage = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('quota');
    }
  };
  assert.ok(core.loadTransactions(throwingStorage).error);
  assert.equal(core.saveTransactions(throwingStorage, sample).ok, false);
});

test('currency formatters format positive, negative, and zero cleanly', () => {
  assert.equal(core.formatCurrency(1234.5), '৳1,234.50');
  assert.equal(core.formatCurrency(-0), '৳0.00');
  assert.equal(core.formatSignedCurrency(50, 'income'), '+৳50.00');
  assert.equal(core.formatSignedCurrency(50, 'expense'), '-৳50.00');
});
