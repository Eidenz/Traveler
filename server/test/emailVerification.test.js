// server/test/emailVerification.test.js
// A new account has to confirm its email address before trips can be shared
// with it — otherwise whoever registers an address first receives what was
// meant for its owner.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { startServer, registerUser, createTrip, client } = require('./helpers');
const { startSmtpSink, textOf, waitFor } = require('./smtpSink');

const withMail = async (extra, run) => {
  const sink = await startSmtpSink();
  const server = await startServer({
    env: {
      EMAIL_HOST: '127.0.0.1',
      EMAIL_PORT: String(sink.port),
      EMAIL_FROM: 'Traveler <no-reply@test.local>',
      FRONTEND_URL: 'https://traveler.test',
      ...extra,
    },
  });
  try {
    await run({ sink, server });
  } finally {
    await server.stop();
    await sink.close();
  }
};

const linkTokenIn = (message) => {
  const match = textOf(message).match(/https:\/\/traveler\.test\/verify-email\/([0-9a-f]{64})/);
  return match && match[1];
};

test('a new account must confirm its address before a trip can be shared with it', async () => {
  await withMail({}, async ({ sink, server }) => {
    const anonymous = client(server.baseUrl);
    assert.equal((await anonymous.get('/auth/config')).data.email_verification, true);

    const owner = await registerUser(server.baseUrl, { name: 'Owner', email: 'verify-owner@test.local' });
    const friend = await registerUser(server.baseUrl, { name: 'Friend', email: 'verify-friend@test.local' });
    assert.equal(friend.user.email_verified, false);
    assert.equal((await friend.api.get('/auth/me')).data.user.email_verified, false);

    // Each got a confirmation email
    assert.ok(await waitFor(() => sink.messages.length === 2));
    const friendMail = sink.messages.find((m) => m.to.includes('<verify-friend@test.local>'));
    const token = linkTokenIn(friendMail);
    assert.ok(token, 'the email carries a confirmation link');
    assert.match(textOf(friendMail), /Subject: Confirm your email address/);

    // An unconfirmed account can use the app on its own...
    const ownTrip = await createTrip(friend.api, { name: 'Solo' });
    assert.ok(ownTrip);
    // ...but cannot be added to someone else's trip
    const tripId = await createTrip(owner.api, { name: 'Shared' });
    const early = await owner.api.post(`/trips/${tripId}/share`, { email: 'verify-friend@test.local', role: 'viewer' });
    assert.equal(early.status, 400);
    assert.match(early.data.message, /not confirmed/);
    assert.equal((await friend.api.get(`/trips/${tripId}`)).status, 403);

    // Wrong and malformed tokens are refused
    assert.equal((await anonymous.post(`/auth/verify-email/${'0'.repeat(64)}`)).status, 400);
    assert.equal((await anonymous.post('/auth/verify-email/nope')).status, 400);

    // The link confirms the address (no session needed: it is opened from a mail client)
    const confirmed = await anonymous.post(`/auth/verify-email/${token}`);
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.data.email, 'verify-friend@test.local');
    assert.equal((await friend.api.get('/auth/me')).data.user.email_verified, true);
    const login = await anonymous.post('/auth/login', { email: 'verify-friend@test.local', password: 'secret123' });
    assert.equal(login.data.user.email_verified, true);
    assert.ok(!('email_verification_token' in login.data.user), 'no token fields in responses');
    assert.ok(!('password' in login.data.user));

    // Now sharing works, and the link cannot be used twice
    const share = await owner.api.post(`/trips/${tripId}/share`, { email: 'verify-friend@test.local', role: 'viewer' });
    assert.equal(share.status, 200);
    assert.equal((await friend.api.get(`/trips/${tripId}`)).status, 200);
    assert.equal((await anonymous.post(`/auth/verify-email/${token}`)).status, 400);
  });
});

test('a new confirmation email can be requested, and replaces the old link', async () => {
  await withMail({}, async ({ sink, server }) => {
    const anonymous = client(server.baseUrl);
    const user = await registerUser(server.baseUrl, { name: 'Again', email: 'verify-again@test.local' });
    assert.ok(await waitFor(() => sink.messages.length === 1));
    const first = linkTokenIn(sink.messages[0]);

    const resend = await user.api.post('/auth/resend-verification');
    assert.equal(resend.status, 200);
    assert.equal(resend.data.email_verified, false);
    assert.ok(await waitFor(() => sink.messages.length === 2));
    const second = linkTokenIn(sink.messages[1]);
    assert.notEqual(second, first);

    assert.equal((await anonymous.post(`/auth/verify-email/${first}`)).status, 400, 'the earlier link no longer works');
    assert.equal((await anonymous.post(`/auth/verify-email/${second}`)).status, 200);

    // Nothing more to send once confirmed
    const done = await user.api.post('/auth/resend-verification');
    assert.equal(done.data.email_verified, true);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(sink.messages.length, 2);

    // Not available to anonymous callers
    assert.equal((await anonymous.post('/auth/resend-verification')).status, 401);
  });
});

test('resetting the password by email also confirms the address', async () => {
  await withMail({}, async ({ sink, server }) => {
    const anonymous = client(server.baseUrl);
    const user = await registerUser(server.baseUrl, { name: 'Reset', email: 'verify-reset@test.local' });
    assert.ok(await waitFor(() => sink.messages.length === 1));

    await anonymous.post('/auth/forgot-password', { email: 'verify-reset@test.local' });
    assert.ok(await waitFor(() => sink.messages.length === 2));
    const reset = textOf(sink.messages[1]).match(/reset-password\/([0-9a-f]{64})/)[1];
    const done = await anonymous.post(`/auth/reset-password/${reset}`, { password: 'new-secret', confirm_password: 'new-secret' });
    assert.equal(done.status, 200);
    assert.equal(done.data.user.email_verified, true);
    assert.equal((await anonymous.withToken(done.data.token).get('/auth/me')).data.user.email_verified, true);
    assert.ok(user);
  });
});

test('without outgoing mail (or when switched off) accounts need no confirmation', async () => {
  // Default test server: no SMTP host
  const plain = await startServer();
  try {
    assert.equal((await client(plain.baseUrl).get('/auth/config')).data.email_verification, false);
    const a = await registerUser(plain.baseUrl, { name: 'A', email: 'plain-a@test.local' });
    const b = await registerUser(plain.baseUrl, { name: 'B', email: 'plain-b@test.local' });
    assert.equal(b.user.email_verified, true);
    const tripId = await createTrip(a.api);
    assert.equal((await a.api.post(`/trips/${tripId}/share`, { email: 'plain-b@test.local', role: 'viewer' })).status, 200);
  } finally {
    await plain.stop();
  }

  // Mail configured, confirmation explicitly off
  await withMail({ EMAIL_VERIFICATION: 'off' }, async ({ sink, server }) => {
    const user = await registerUser(server.baseUrl, { name: 'Off', email: 'off@test.local' });
    assert.equal(user.user.email_verified, true);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(sink.messages.length, 0, 'no confirmation email is sent');
  });
});

test('accounts that existed before the feature count as confirmed', async () => {
  // Rebuild the pre-feature state on a scratch database: all migrations, then
  // roll the schema back to version 17 with a user in it, and migrate again.
  const Database = require('better-sqlite3');
  const { runMigrations } = require('../db/migrate');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'traveler-verify-'));
  const db = new Database(path.join(dir, 'legacy.db'));
  try {
    await runMigrations(db);
    // (`language` came with migration 019, which runs again from 17 too)
    for (const column of ['email_verified_at', 'email_verification_token', 'email_verification_expires', 'language']) {
      db.exec(`ALTER TABLE users DROP COLUMN ${column}`);
    }
    db.pragma('user_version = 17');
    db.prepare('INSERT INTO users (name, email, password) VALUES (?, ?, ?)').run('Legacy', 'legacy@test.local', 'x');

    await runMigrations(db);
    const row = db.prepare('SELECT email_verified_at FROM users WHERE email = ?').get('legacy@test.local');
    assert.ok(row.email_verified_at > 0, 'an existing account is not asked to confirm anything');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
