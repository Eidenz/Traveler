// server/utils/userLookup.js
const { db } = require('../db/database');

/** Canonical form for a NEW address: trimmed, lower case. */
const normalizeEmail = (email) => String(email ?? '').trim().toLowerCase();

/**
 * Find a user by email without caring about letter case, so "Ana@Mail.com"
 * and "ana@mail.com" are the same person at login, password reset, sign-up
 * and trip sharing.
 *
 * Accounts created before addresses were normalised keep whatever case they
 * were typed in. Should two of those differ only by case, the exact match
 * wins — each stays reachable by typing its address as registered.
 */
const findUserByEmail = (email) => {
  const raw = String(email ?? '').trim();
  if (!raw) return undefined;
  return db.prepare(`
    SELECT * FROM users
    WHERE email = ? COLLATE NOCASE
    ORDER BY (email = ?) DESC, id ASC
    LIMIT 1
  `).get(raw, raw);
};

module.exports = { normalizeEmail, findUserByEmail };
