// server/controllers/budgetController.js

const { db } = require('../db/database');
const { authorizeTrip, getTripIdForExpense } = require('../utils/tripAuth');
const { validationResult } = require('express-validator');
const { emitToTrip } = require('../utils/socketService');
const { getRate, isValidCode, symbolFor } = require('../utils/currencyService');

/** Trip member ids for validation of payers/participants. */
const getTripMemberIds = (tripId) =>
  db.prepare('SELECT user_id FROM trip_members WHERE trip_id = ?').all(tripId).map(m => m.user_id);

/**
 * Normalize settlement fields from a request body.
 * Returns { paidBy, splitIds } (both null when not participating in
 * settlement) or `false` when the payer/participants aren't trip members.
 */
const resolveSettlementFields = (body, tripId, alreadyOnExpense = []) => {
  const rawPaidBy = body.paid_by;
  if (rawPaidBy === undefined || rawPaidBy === null || rawPaidBy === '') {
    return { paidBy: null, splitIds: null };
  }
  const paidBy = parseInt(rawPaidBy, 10);
  // Trip members, plus whoever is already on this expense: someone removed
  // from the trip since must not make the expense impossible to edit
  const members = new Set([...getTripMemberIds(tripId), ...alreadyOnExpense]);
  if (Number.isNaN(paidBy) || !members.has(paidBy)) return false;

  let splitIds = Array.isArray(body.split_user_ids) ? body.split_user_ids.map(Number) : [];
  splitIds = [...new Set(splitIds)];
  if (splitIds.length === 0) splitIds = [...members]; // default: everyone
  if (splitIds.some(id => Number.isNaN(id) || !members.has(id))) return false;
  return { paidBy, splitIds };
};

const writeSplits = db.transaction((expenseId, splitIds) => {
  db.prepare('DELETE FROM expense_splits WHERE expense_id = ?').run(expenseId);
  const ins = db.prepare('INSERT INTO expense_splits (expense_id, user_id) VALUES (?, ?)');
  for (const uid of splitIds) ins.run(expenseId, uid);
});

// An expense can point at the trip item it pays for
const REFERENCE_TABLES = { activity: 'activities', lodging: 'lodging', transportation: 'transportation' };

/**
 * Normalize reference fields from a request body.
 * Returns null (fields absent — leave unchanged), { refType, refId } (set or
 * explicit clear with nulls), or `false` when the type is unknown or the item
 * doesn't belong to the budget's trip.
 */
const resolveExpenseReference = (body, tripId) => {
  if (body.reference_type === undefined && body.reference_id === undefined) return null;
  const refType = body.reference_type || null;
  const refId = parseInt(body.reference_id, 10) || null;
  if (!refType || !refId) return { refType: null, refId: null }; // clear the link
  const table = REFERENCE_TABLES[refType];
  if (!table) return false;
  const item = db.prepare(`SELECT trip_id FROM ${table} WHERE id = ?`).get(refId);
  if (!item || String(item.trip_id) !== String(tripId)) return false;
  return { refType, refId };
};

/** Attach split_user_ids to a list of expenses. */
const attachSplits = (expenses) => {
  if (expenses.length === 0) return expenses;
  const placeholders = expenses.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT expense_id, user_id FROM expense_splits WHERE expense_id IN (${placeholders})`
  ).all(...expenses.map(e => e.id));
  const byExpense = new Map();
  rows.forEach(r => {
    if (!byExpense.has(r.expense_id)) byExpense.set(r.expense_id, []);
    byExpense.get(r.expense_id).push(r.user_id);
  });
  return expenses.map(e => ({ ...e, split_user_ids: byExpense.get(e.id) || [] }));
};

/**
 * Get a budget for a trip
 */
const getTripBudget = async (req, res) => {
  try {
    const { tripId } = req.params;

    // Get budget
    const budget = db.prepare('SELECT * FROM budgets WHERE trip_id = ?').get(tripId);

    // If no budget exists, return null
    if (!budget) {
      return res.status(200).json({ budget: null, expenses: [] });
    }

    // Get expenses (with settlement splits)
    const expenses = attachSplits(
      db.prepare('SELECT * FROM expenses WHERE budget_id = ? ORDER BY date DESC').all(budget.id)
    );

    // Home-currency conversion: the requester's own home currency wins,
    // the budget-level code is only a fallback — friends in USD and EUR
    // each see their own conversion of the same shared budget
    let conversion = null;
    const userHome = db.prepare('SELECT home_currency_code FROM users WHERE id = ?')
      .get(req.user.id)?.home_currency_code;
    const homeCode = isValidCode(userHome) ? userHome : budget.home_currency_code;
    if (isValidCode(budget.currency_code) && isValidCode(homeCode)
        && budget.currency_code !== homeCode) {
      const rate = await getRate(budget.currency_code, homeCode);
      if (rate) {
        conversion = {
          home_currency_code: homeCode,
          rate: rate.rate,
          rate_fetched_at: rate.fetched_at,
        };
      }
    }

    // Calculate category totals
    const categories = ['transport', 'lodging', 'activities', 'food', 'other'];
    const categoryTotals = {};

    categories.forEach(category => {
      const total = db.prepare(`
        SELECT SUM(amount) as total FROM expenses 
        WHERE budget_id = ? AND category = ?
      `).get(budget.id, category);

      categoryTotals[category] = total.total || 0;
    });

    // Calculate total spent
    const totalSpent = db.prepare('SELECT SUM(amount) as total FROM expenses WHERE budget_id = ?')
      .get(budget.id).total || 0;

    return res.status(200).json({
      budget,
      expenses,
      categoryTotals,
      totalSpent,
      conversion
    });
  } catch (error) {
    console.error('Get trip budget error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Create a budget for a trip
 */
const createBudget = (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { tripId } = req.params;
    const { total_amount, currency, currency_code, home_currency_code } = req.body;

    for (const code of [currency_code, home_currency_code]) {
      if (code && !isValidCode(code)) {
        return res.status(400).json({ message: 'Currency codes must be 3-letter ISO codes (e.g. JPY)' });
      }
    }

    // Check if trip exists
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    // Check if budget already exists
    const existingBudget = db.prepare('SELECT * FROM budgets WHERE trip_id = ?').get(tripId);
    if (existingBudget) {
      return res.status(400).json({ message: 'Budget already exists for this trip' });
    }

    // Insert budget
    const insert = db.prepare(`
      INSERT INTO budgets (trip_id, total_amount, currency, currency_code, home_currency_code)
      VALUES (?, ?, ?, ?, ?)
    `);

    // The display symbol follows the ISO code automatically ('JPY' -> '¥')
    const symbol = currency_code ? symbolFor(currency_code) : (currency || '$');
    const result = insert.run(tripId, total_amount, symbol, currency_code || null, home_currency_code || null);

    // Get the created budget
    const budget = db.prepare('SELECT * FROM budgets WHERE id = ?').get(result.lastInsertRowid);

    // Emit socket event for real-time updates
    emitToTrip(tripId, 'budget:created', budget);

    return res.status(201).json({
      message: 'Budget created successfully',
      budget
    });
  } catch (error) {
    console.error('Create budget error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Update a budget
 */
const updateBudget = (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { budgetId } = req.params;
    const { total_amount, currency, currency_code, home_currency_code } = req.body;

    for (const code of [currency_code, home_currency_code]) {
      if (code && !isValidCode(code)) {
        return res.status(400).json({ message: 'Currency codes must be 3-letter ISO codes (e.g. JPY)' });
      }
    }

    // Check if budget exists
    const budget = db.prepare('SELECT * FROM budgets WHERE id = ?').get(budgetId);
    if (!budget) {
      return res.status(404).json({ message: 'Budget not found' });
    }

    // Authorize against the budget's own trip (route middleware trusts a client-supplied id)
    if (!authorizeTrip(res, budget.trip_id, req.user.id, 'edit')) return;

    // Update budget (undefined keeps, empty string clears a code)
    const nextCode = (incoming, current) =>
      incoming === undefined ? current : (incoming || null);

    const update = db.prepare(`
      UPDATE budgets
      SET total_amount = ?, currency = ?, currency_code = ?, home_currency_code = ?
      WHERE id = ?
    `);

    const finalCode = nextCode(currency_code, budget.currency_code);
    update.run(
      total_amount,
      finalCode ? symbolFor(finalCode) : (currency || budget.currency),
      finalCode,
      nextCode(home_currency_code, budget.home_currency_code),
      budgetId
    );

    // Get updated budget
    const updatedBudget = db.prepare('SELECT * FROM budgets WHERE id = ?').get(budgetId);

    // Emit socket event for real-time updates
    emitToTrip(updatedBudget.trip_id, 'budget:updated', updatedBudget);

    return res.status(200).json({
      message: 'Budget updated successfully',
      budget: updatedBudget
    });
  } catch (error) {
    console.error('Update budget error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Add an expense to a budget
 */
const addExpense = (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { budgetId } = req.params;
    const { name, amount, category, date, notes } = req.body;

    // Check if budget exists
    const budget = db.prepare('SELECT * FROM budgets WHERE id = ?').get(budgetId);
    if (!budget) {
      return res.status(404).json({ message: 'Budget not found' });
    }

    // Authorize against the budget's own trip (route middleware trusts a client-supplied id)
    if (!authorizeTrip(res, budget.trip_id, req.user.id, 'edit')) return;

    // Settlement fields (optional): payer + equal-split participants
    const settlement = resolveSettlementFields(req.body, budget.trip_id);
    if (settlement === false) {
      return res.status(400).json({ message: 'Payer and participants must be trip members' });
    }

    // Optional link to the trip item this expense pays for
    const reference = resolveExpenseReference(req.body, budget.trip_id);
    if (reference === false) {
      return res.status(400).json({ message: 'Linked item must belong to the same trip' });
    }

    // Insert expense
    const insert = db.prepare(`
      INSERT INTO expenses (budget_id, name, amount, category, date, notes, paid_by, reference_type, reference_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = insert.run(
      budgetId, name, amount, category, date, notes || null, settlement.paidBy,
      reference?.refType ?? null, reference?.refId ?? null
    );
    if (settlement.splitIds) writeSplits(result.lastInsertRowid, settlement.splitIds);

    // Get the created expense
    const [expense] = attachSplits([
      db.prepare('SELECT * FROM expenses WHERE id = ?').get(result.lastInsertRowid)
    ]);

    // Calculate new total spent
    const totalSpent = db.prepare('SELECT SUM(amount) as total FROM expenses WHERE budget_id = ?')
      .get(budgetId).total || 0;

    // Emit socket event for real-time updates
    emitToTrip(budget.trip_id, 'expense:created', { expense, totalSpent, budgetId: Number(budgetId) });

    return res.status(201).json({
      message: 'Expense added successfully',
      expense,
      totalSpent
    });
  } catch (error) {
    console.error('Add expense error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Update an expense
 */
const updateExpense = (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { expenseId } = req.params;
    const { name, amount, category, date, notes } = req.body;

    // Check if expense exists
    const expense = db.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId);
    if (!expense) {
      return res.status(404).json({ message: 'Expense not found' });
    }

    // Authorize against the expense's own trip (route middleware trusts a client-supplied id)
    if (!authorizeTrip(res, getTripIdForExpense(expense.id), req.user.id, 'edit')) return;

    // Get budget to find trip_id
    const budget = db.prepare('SELECT * FROM budgets WHERE id = ?').get(expense.budget_id);

    // Settlement fields: absent keeps current, '' clears the payer
    let paidBy = expense.paid_by;
    if (req.body.paid_by !== undefined) {
      const onExpense = db.prepare('SELECT user_id FROM expense_splits WHERE expense_id = ?')
        .all(expenseId).map((r) => r.user_id);
      if (expense.paid_by) onExpense.push(expense.paid_by);
      const settlement = resolveSettlementFields(req.body, budget.trip_id, onExpense);
      if (settlement === false) {
        return res.status(400).json({ message: 'Payer and participants must be trip members' });
      }
      paidBy = settlement.paidBy;
      writeSplits(expenseId, settlement.splitIds || []);
    }

    // Reference fields: absent keeps current, '' / null clears the link
    let refType = expense.reference_type;
    let refId = expense.reference_id;
    const reference = resolveExpenseReference(req.body, budget.trip_id);
    if (reference === false) {
      return res.status(400).json({ message: 'Linked item must belong to the same trip' });
    }
    if (reference) {
      refType = reference.refType;
      refId = reference.refId;
    }

    // Update expense
    const update = db.prepare(`
      UPDATE expenses
      SET name = ?, amount = ?, category = ?, date = ?, notes = ?, paid_by = ?,
          reference_type = ?, reference_id = ?
      WHERE id = ?
    `);

    update.run(
      name || expense.name,
      // 0 is a valid amount; only an absent field keeps the old one
      amount !== undefined && amount !== null && amount !== '' ? amount : expense.amount,
      category || expense.category,
      date || expense.date,
      notes !== undefined ? notes : expense.notes,
      paidBy,
      refType,
      refId,
      expenseId
    );

    // Get updated expense
    const [updatedExpense] = attachSplits([
      db.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId)
    ]);

    // Calculate new total spent
    const totalSpent = db.prepare('SELECT SUM(amount) as total FROM expenses WHERE budget_id = ?')
      .get(expense.budget_id).total || 0;

    // Emit socket event for real-time updates
    if (budget) {
      emitToTrip(budget.trip_id, 'expense:updated', { expense: updatedExpense, totalSpent, budgetId: expense.budget_id });
    }

    return res.status(200).json({
      message: 'Expense updated successfully',
      expense: updatedExpense,
      totalSpent
    });
  } catch (error) {
    console.error('Update expense error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Delete an expense
 */
const deleteExpense = (req, res) => {
  try {
    const { expenseId } = req.params;

    // Check if expense exists
    const expense = db.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId);
    if (!expense) {
      return res.status(404).json({ message: 'Expense not found' });
    }

    // Authorize against the expense's own trip (route middleware trusts a client-supplied id)
    if (!authorizeTrip(res, getTripIdForExpense(expense.id), req.user.id, 'edit')) return;

    const budgetId = expense.budget_id;

    // Get budget to find trip_id
    const budget = db.prepare('SELECT * FROM budgets WHERE id = ?').get(budgetId);

    // Delete expense
    db.prepare('DELETE FROM expenses WHERE id = ?').run(expenseId);

    // Calculate new total spent
    const totalSpent = db.prepare('SELECT SUM(amount) as total FROM expenses WHERE budget_id = ?')
      .get(budgetId).total || 0;

    // Emit socket event for real-time updates
    if (budget) {
      emitToTrip(budget.trip_id, 'expense:deleted', { expenseId: Number(expenseId), totalSpent, budgetId });
    }

    return res.status(200).json({
      message: 'Expense deleted successfully',
      totalSpent
    });
  } catch (error) {
    console.error('Delete expense error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Delete a budget and all its expenses
 */
const deleteBudget = (req, res) => {
  try {
    const { budgetId } = req.params;

    // Check if budget exists
    const budget = db.prepare('SELECT * FROM budgets WHERE id = ?').get(budgetId);
    if (!budget) {
      return res.status(404).json({ message: 'Budget not found' });
    }

    // Authorize against the budget's own trip (route middleware trusts a client-supplied id)
    if (!authorizeTrip(res, budget.trip_id, req.user.id, 'edit')) return;

    // Store tripId before deletion
    const tripId = budget.trip_id;

    // Start a transaction to delete the budget and all its expenses
    db.prepare('BEGIN TRANSACTION').run();

    try {
      // Delete all expenses for this budget
      db.prepare('DELETE FROM expenses WHERE budget_id = ?').run(budgetId);

      // Recorded "A paid B" payments settle THESE expenses. Left behind, they
      // would show up as debts in the opposite direction in any budget
      // created for the trip afterwards.
      db.prepare('DELETE FROM settlement_payments WHERE trip_id = ?').run(tripId);

      // Delete the budget
      db.prepare('DELETE FROM budgets WHERE id = ?').run(budgetId);

      // Commit transaction
      db.prepare('COMMIT').run();

      // Emit socket event for real-time updates
      emitToTrip(tripId, 'budget:deleted', { budgetId: Number(budgetId) });

      return res.status(200).json({
        message: 'Budget deleted successfully'
      });
    } catch (error) {
      // Rollback on error
      db.prepare('ROLLBACK').run();
      throw error;
    }
  } catch (error) {
    console.error('Delete budget error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/** Decimal places of a currency: 0 for JPY, 2 for EUR, 3 for KWD. */
const currencyDecimals = (code) => {
  if (!isValidCode(code)) return 2;
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: code })
      .resolvedOptions().maximumFractionDigits;
  } catch {
    return 2;
  }
};

/**
 * Who-owes-whom for a trip's shared expenses. Only expenses with a payer
 * participate; each participant owes amount/participants to the payer
 * (payers in their own split consume their share naturally). Transfers are
 * reduced greedily so the group settles in few payments.
 */
const computeSettlement = (tripId) => {
    const budget = db.prepare('SELECT * FROM budgets WHERE trip_id = ?').get(tripId);
    if (!budget) {
      return { balances: [], transfers: [], payments: [], progress: { total: 0, remaining: 0, ratio: 1 }, currency: '$', currency_code: null, decimals: 2 };
    }

    // All arithmetic is done in whole minor units (cents; whole yen for JPY)
    // so the balances add up to exactly zero. Splitting in floating point and
    // rounding each person separately left a cent that nobody could settle —
    // "you owe 0.01" for ever, next to "all settled".
    const decimals = currencyDecimals(budget.currency_code);
    const factor = 10 ** decimals;
    const toMinor = (amount) => Math.round(Number(amount) * factor);
    const fromMinor = (minor) => minor / factor;

    const expenses = attachSplits(
      db.prepare('SELECT * FROM expenses WHERE budget_id = ? AND paid_by IS NOT NULL').all(budget.id)
    );

    const balances = new Map(); // userId -> net minor units; positive = is owed money
    const add = (userId, minor) => balances.set(userId, (balances.get(userId) || 0) + minor);
    for (const e of expenses) {
      const participants = [...e.split_user_ids].sort((a, b) => a - b);
      const n = participants.length;
      if (n === 0) continue;
      const total = toMinor(e.amount);
      const base = Math.trunc(total / n);
      // The units that do not divide evenly go to consecutive participants,
      // starting at a position that varies per expense so it is not always
      // the same person who carries the extra cent.
      const extra = total - base * n;           // same sign as total, |extra| < n
      const step = Math.sign(extra);
      const start = e.id % n;
      add(e.paid_by, total);
      participants.forEach((uid, index) => {
        const offset = (index - start + n) % n;
        add(uid, -(base + (offset < Math.abs(extra) ? step : 0)));
      });
    }

    // Total debt before any payments: the denominator for the progress bar
    const totalDebt = [...balances.values()].reduce((sum, n) => sum + Math.max(0, -n), 0);

    // Recorded payments move the balances toward zero: paying reduces the
    // payer's debt and the receiver's credit
    const payments = db.prepare(`
      SELECT sp.*, uf.name as from_name, ut.name as to_name, uc.name as created_by_name
      FROM settlement_payments sp
      JOIN users uf ON uf.id = sp.from_user
      JOIN users ut ON ut.id = sp.to_user
      JOIN users uc ON uc.id = sp.created_by
      WHERE sp.trip_id = ?
      ORDER BY sp.created_at DESC
    `).all(tripId);
    for (const pmt of payments) {
      const amount = toMinor(pmt.amount);
      add(pmt.from_user, amount);
      add(pmt.to_user, -amount);
    }

    const members = db.prepare(`
      SELECT u.id, u.name FROM trip_members tm JOIN users u ON u.id = tm.user_id WHERE tm.trip_id = ?
    `).all(tripId);
    const nameOf = new Map(members.map(m => [m.id, m.name]));

    const open = [...balances.entries()]
      .filter(([, minor]) => minor !== 0)
      .map(([user_id, minor]) => ({ user_id, name: nameOf.get(user_id) || 'Former member', minor }))
      .sort((a, b) => b.minor - a.minor);

    // Greedy matching: largest debtor pays largest creditor
    const debtors = open.filter(b => b.minor < 0).map(b => ({ ...b, owes: -b.minor }));
    const creditors = open.filter(b => b.minor > 0).map(b => ({ ...b, owed: b.minor }));
    const transfers = [];
    let i = 0, j = 0;
    while (i < debtors.length && j < creditors.length) {
      const pay = Math.min(debtors[i].owes, creditors[j].owed);
      transfers.push({
        from: debtors[i].user_id, from_name: debtors[i].name,
        to: creditors[j].user_id, to_name: creditors[j].name,
        amount: fromMinor(pay),
      });
      debtors[i].owes -= pay;
      creditors[j].owed -= pay;
      if (debtors[i].owes === 0) i++;
      if (creditors[j].owed === 0) j++;
    }

    const remaining = open.reduce((sum, b) => sum + Math.max(0, -b.minor), 0);
    const progress = totalDebt > 0
      ? Math.min(1, Math.max(0, (totalDebt - remaining) / totalDebt))
      : 1;

    return {
      balances: open.map(({ user_id, name, minor }) => ({ user_id, name, net: fromMinor(minor) })),
      transfers,
      payments,
      progress: { total: fromMinor(totalDebt), remaining: fromMinor(remaining), ratio: progress },
      currency: budget.currency || '$',
      currency_code: budget.currency_code || null,
      // How many decimal places amounts in this currency have (0 for JPY)
      decimals,
    };
};

const getSettlement = (req, res) => {
  try {
    return res.status(200).json(computeSettlement(req.params.tripId));
  } catch (error) {
    console.error('Get settlement error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Record a settlement payment (the "mark as paid" action on a transfer).
 *
 * Deliberately permissive (reviewed and kept, 2026-07-28): ANY editor may
 * record a payment between ANY two members — this is a trusted-friends
 * ledger, not a banking app, and the flexibility (backfilling, ticking off
 * lazy friends) beats strict permissions. Mitigations are attribution
 * (created_by shown in the history) and one-tap undo. Do not tighten this
 * without a new decision.
 */
const addSettlementPayment = (req, res) => {
  try {
    const { tripId } = req.params;
    const { from_user, to_user, amount } = req.body;

    const from = parseInt(from_user, 10);
    const to = parseInt(to_user, 10);
    const amt = Math.round(parseFloat(amount) * 100) / 100;
    if (Number.isNaN(from) || Number.isNaN(to) || from === to || !(amt > 0)) {
      return res.status(400).json({ message: 'Invalid payment' });
    }
    // Current members, plus anyone who still has an open balance here: a
    // person removed from the trip can still owe or be owed, and that
    // transfer must remain settleable.
    const allowed = new Set(getTripMemberIds(tripId));
    computeSettlement(tripId).balances.forEach((b) => allowed.add(b.user_id));
    if (!allowed.has(from) || !allowed.has(to)) {
      return res.status(400).json({ message: 'Payer and receiver must be part of this trip\'s expenses' });
    }

    const result = db.prepare(`
      INSERT INTO settlement_payments (trip_id, from_user, to_user, amount, created_by)
      VALUES (?, ?, ?, ?, ?)
    `).run(tripId, from, to, amt, req.user.id);

    // Everyone looking at the settle-up card sees it change
    emitToTrip(tripId, 'settlement:updated', { tripId });

    return res.status(201).json({ id: result.lastInsertRowid });
  } catch (error) {
    console.error('Add settlement payment error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Undo a recorded settlement payment.
 */
const deleteSettlementPayment = (req, res) => {
  try {
    const { paymentId } = req.params;
    const payment = db.prepare('SELECT * FROM settlement_payments WHERE id = ?').get(paymentId);
    if (!payment) {
      return res.status(404).json({ message: 'Payment not found' });
    }
    // Authorize against the payment's own trip (resource-id route rule)
    if (!authorizeTrip(res, payment.trip_id, req.user.id, 'edit')) return;

    db.prepare('DELETE FROM settlement_payments WHERE id = ?').run(paymentId);
    emitToTrip(payment.trip_id, 'settlement:updated', { tripId: payment.trip_id });
    return res.status(200).json({ message: 'Payment removed' });
  } catch (error) {
    console.error('Delete settlement payment error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

module.exports = {
  getTripBudget,
  computeSettlement,
  getSettlement,
  addSettlementPayment,
  deleteSettlementPayment,
  createBudget,
  updateBudget,
  addExpense,
  updateExpense,
  deleteExpense,
  deleteBudget
};