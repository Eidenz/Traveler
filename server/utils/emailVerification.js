// server/utils/emailVerification.js
// Confirming that a new account really owns its email address.
//
// Why: registration takes any address. Without a check, someone can sign up
// with a friend's address before the friend does and then receive every trip
// shared with it. An unconfirmed account can use the app on its own, but it
// cannot be added to other people's trips until the link in the confirmation
// email has been opened.

const crypto = require('crypto');
const { db } = require('../db/database');
const { sendEmail } = require('./emailService');
const { tr } = require('./emailI18n');

// Confirmation needs working outgoing mail. EMAIL_VERIFICATION=on|off forces
// it; left unset it follows whether an SMTP host is configured — an instance
// that cannot send mail must not lock its users out of being invited.
const setting = String(process.env.EMAIL_VERIFICATION || '').trim().toLowerCase();
const VERIFICATION_ENABLED = ['on', 'true', '1', 'yes'].includes(setting)
  || (!['off', 'false', '0', 'no'].includes(setting) && !!process.env.EMAIL_HOST);

// How long a confirmation link stays valid
const LINK_TTL_MS = 48 * 60 * 60 * 1000;

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

/** Whether this user row may be treated as owning its address. */
const isEmailVerified = (user) => !VERIFICATION_ENABLED || !!user?.email_verified_at;

/** Mark an address as confirmed (also used after a password reset by email). */
const markEmailVerified = (userId) => {
  db.prepare(`
    UPDATE users
    SET email_verified_at = COALESCE(email_verified_at, ?),
        email_verification_token = NULL,
        email_verification_expires = NULL
    WHERE id = ?
  `).run(Math.floor(Date.now() / 1000), userId);
};

/**
 * Create a fresh confirmation link for the user and email it. Any link sent
 * earlier stops working.
 */
const sendVerificationEmail = (user) => {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('UPDATE users SET email_verification_token = ?, email_verification_expires = ? WHERE id = ?')
    .run(hashToken(token), Date.now() + LINK_TTL_MS, user.id);

  sendEmail(
    user.email,
    tr(user.language, 'subject.verify'),
    'email-verification-template',
    {
      userName: user.name,
      userEmail: user.email,
      verifyLink: `${process.env.FRONTEND_URL}/verify-email/${token}`,
    },
    { language: user.language }
  );
};

/**
 * Confirm the address a token was issued for.
 * @returns {object|null} the user row, or null for an unknown or expired token
 */
const verifyEmailToken = (token) => {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
  const user = db.prepare(
    'SELECT * FROM users WHERE email_verification_token = ? AND email_verification_expires > ?'
  ).get(hashToken(token), Date.now());
  if (!user) return null;
  markEmailVerified(user.id);
  return user;
};

module.exports = {
  VERIFICATION_ENABLED,
  isEmailVerified,
  markEmailVerified,
  sendVerificationEmail,
  verifyEmailToken,
};
