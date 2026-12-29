// server/controllers/authController.js
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { db } = require('../db/database');
const { validationResult } = require('express-validator');
const { sendEmail } = require('../utils/emailService'); // Added
const { normalizeEmail, findUserByEmail } = require('../utils/userLookup');
const { tr, normalizeLanguage } = require('../utils/emailI18n');
const {
  VERIFICATION_ENABLED, isEmailVerified, markEmailVerified, sendVerificationEmail, verifyEmailToken
} = require('../utils/emailVerification');

/**
 * A user row as the client may see it: no password hash, no reset or
 * confirmation tokens, and `email_verified` as a plain yes/no.
 */
const publicUser = (row) => {
  const {
    password, resetPasswordToken, resetPasswordExpires,
    email_verification_token, email_verification_expires,
    ...rest
  } = row;
  return { ...rest, email_verified: isEmailVerified(row) };
};

// Self-service sign-up can be closed on private instances (existing accounts
// keep working; new people are then added by whoever runs the server, by
// opening it temporarily). Anything but an explicit off value leaves it open.
const REGISTRATION_OPEN = !['false', '0', 'no', 'off']
  .includes(String(process.env.ALLOW_REGISTRATION ?? 'true').trim().toLowerCase());

// Session token lifetimes. Kept short-ish because tokens cannot be revoked
// individually — only en masse via password_changed_at. Active clients stay
// logged in by refreshing on app load (POST /auth/refresh). "Remember me" at
// login opts into the long lifetime; the choice rides along as a `remember`
// claim so refresh and password change preserve it.
const JWT_EXPIRY = process.env.JWT_EXPIRY || '3d';
const JWT_REMEMBER_EXPIRY = process.env.JWT_REMEMBER_EXPIRY || '30d';

const signSessionToken = (userId, { remember = false } = {}) =>
  jwt.sign(
    remember ? { userId, remember: true } : { userId },
    process.env.JWT_SECRET,
    { expiresIn: remember ? JWT_REMEMBER_EXPIRY : JWT_EXPIRY }
  );

/**
 * Register a new user
 */
const register = async (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    if (!REGISTRATION_OPEN) {
      return res.status(403).json({ message: 'Registration is closed on this server' });
    }

    const { name, password } = req.body;
    // Addresses are stored lower-cased and matched case-insensitively
    const email = normalizeEmail(req.body.email);

    // Check if user already exists
    const existingUser = findUserByEmail(email);
    if (existingUser) {
      return res.status(400).json({ message: 'User already exists with this email' });
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Insert user into database
    // Default receiveEmails is 1 (true) as set in the schema.
    // With email confirmation on, the address starts out unconfirmed and a
    // link is emailed; without it (no outgoing mail) it counts as confirmed.
    // `language`: what the sign-up page was shown in, so the emails that
    // follow (starting with the confirmation one) are in the same language
    const insert = db.prepare('INSERT INTO users (name, email, password, email_verified_at, language) VALUES (?, ?, ?, ?, ?)');
    const result = insert.run(
      name, email, hashedPassword,
      VERIFICATION_ENABLED ? null : Math.floor(Date.now() / 1000),
      req.body.language ? normalizeLanguage(req.body.language) : null
    );

    // Create JWT token
    const token = signSessionToken(result.lastInsertRowid);

    // Get user info including receiveEmails
    const row = db.prepare('SELECT id, name, email, receiveEmails, email_verified_at, language FROM users WHERE id = ?').get(result.lastInsertRowid);
    if (VERIFICATION_ENABLED) sendVerificationEmail(row);
    const { email_verified_at, ...user } = row;
    user.email_verified = isEmailVerified(row);

    return res.status(201).json({
      message: 'User registered successfully',
      user,
      token
    });
  } catch (error) {
    console.error('Registration error:', error);
    return res.status(500).json({ message: 'Server error during registration' });
  }
};

/**
 * Login a user
 */
const login = async (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { email, password } = req.body;

    // Check if user exists
    const user = findUserByEmail(email);
    if (!user) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    // Check password
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    // Create JWT token ("Remember me" opts into the long-lived session)
    const remember = req.body.remember_me === true || req.body.remember_me === 'true';
    const token = signSessionToken(user.id, { remember });

    // Return user info without password or token fields
    return res.status(200).json({
      message: 'Login successful',
      user: publicUser(user),
      token
    });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({ message: 'Server error during login' });
  }
};

/**
 * Get current user profile
 */
const getCurrentUser = (req, res) => {
  try {
    return res.status(200).json({
      user: req.user
    });
  } catch (error) {
    console.error('Get current user error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Handle forgot password request
 */
const forgotPassword = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { email } = req.body;
    const user = findUserByEmail(email);

    if (!user) {
      // Don't reveal if user exists or not
      return res.status(200).json({ message: 'If an account with that email exists, a password reset link has been sent.' });
    }

    // Generate reset token
    const resetToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto
      .createHash('sha256')
      .update(resetToken)
      .digest('hex');

    // Set token expiry (1 hour from now)
    const expires = Date.now() + 3600000; // 1 hour in milliseconds

    // Save token and expiry to user record
    db.prepare('UPDATE users SET resetPasswordToken = ?, resetPasswordExpires = ? WHERE id = ?')
      .run(hashedToken, expires, user.id);

    // Create reset URL
    const resetUrl = `${process.env.FRONTEND_URL}/reset-password/${resetToken}`;

    // Send email
    const emailData = {
      userName: user.name,
      userEmail: user.email,
      resetLink: resetUrl
    };

    sendEmail(
      user.email,
      tr(user.language, 'subject.reset'),
      'password-reset-template',
      emailData,
      { language: user.language }
    );

    return res.status(200).json({ message: 'If an account with that email exists, a password reset link has been sent.' });

  } catch (error) {
    console.error('Forgot password error:', error);
    // Clear token fields in case of error during email sending etc.
    // db.prepare('UPDATE users SET resetPasswordToken = NULL, resetPasswordExpires = NULL WHERE email = ?').run(req.body.email); // Optional: Decide if needed
    return res.status(500).json({ message: 'Server error during password reset request' });
  }
};

/**
 * Handle reset password action
 */
const resetPassword = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    // Get hashed token from URL params
    const resetToken = req.params.token;
    const hashedToken = crypto
      .createHash('sha256')
      .update(resetToken)
      .digest('hex');

    // Find user by token and check expiry
    const user = db.prepare('SELECT * FROM users WHERE resetPasswordToken = ? AND resetPasswordExpires > ?')
      .get(hashedToken, Date.now());

    if (!user) {
      return res.status(400).json({ message: 'Password reset token is invalid or has expired.' });
    }

    // Hash new password
    const { password } = req.body;
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Update password, clear reset token fields, and revoke every previously
    // issued session token (tokens with iat < password_changed_at are
    // rejected by the auth middleware). Same clock source as jwt's iat so the
    // fresh token signed below (same second or later) stays valid.
    const changedAt = Math.floor(Date.now() / 1000);
    db.prepare('UPDATE users SET password = ?, password_changed_at = ?, resetPasswordToken = NULL, resetPasswordExpires = NULL WHERE id = ?')
      .run(hashedPassword, changedAt, user.id);

    // The reset link reached them by email: that also proves the address is theirs
    markEmailVerified(user.id);

    // Optionally, log the user in or just send success message
    // Create JWT token
    const token = signSessionToken(user.id);

    return res.status(200).json({
      message: 'Password reset successfully.',
      user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)),
      token: token // Send new token for immediate login
    });

  } catch (error) {
    console.error('Reset password error:', error);
    return res.status(500).json({ message: 'Server error during password reset' });
  }
};

/**
 * Issue a fresh session token for an already-authenticated user (sliding
 * session: the client calls this on app load so active users never hit the
 * expiry, while a stolen token still dies within JWT_EXPIRY).
 */
const refreshToken = (req, res) => {
  try {
    const token = signSessionToken(req.user.id, { remember: !!req.tokenClaims?.remember });
    return res.status(200).json({ token });
  } catch (error) {
    console.error('Token refresh error:', error);
    return res.status(500).json({ message: 'Server error during token refresh' });
  }
};

/**
 * Public, static facts the sign-in pages need before anyone is logged in.
 */
const getAuthConfig = (req, res) => {
  return res.status(200).json({
    registration_open: REGISTRATION_OPEN,
    email_verification: VERIFICATION_ENABLED,
  });
};

/**
 * Confirm an email address with the token from the emailed link. Public: the
 * link is opened from a mail client, often in a browser with no session.
 */
const verifyEmail = (req, res) => {
  try {
    const user = verifyEmailToken(req.params.token);
    if (!user) {
      return res.status(400).json({ message: 'This confirmation link is invalid or has expired.' });
    }
    return res.status(200).json({ message: 'Email address confirmed.', email: user.email });
  } catch (error) {
    console.error('Verify email error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Send the signed-in user a new confirmation link.
 */
const resendVerification = (req, res) => {
  try {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (isEmailVerified(user)) {
      return res.status(200).json({ message: 'Your email address is already confirmed.', email_verified: true });
    }
    sendVerificationEmail(user);
    return res.status(200).json({ message: 'Confirmation email sent.', email_verified: false });
  } catch (error) {
    console.error('Resend verification error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

module.exports = {
  getAuthConfig,
  verifyEmail,
  resendVerification,
  register,
  login,
  getCurrentUser,
  forgotPassword,
  resetPassword,
  refreshToken,
  signSessionToken
};