// server/test/email.test.js
// Outgoing mail, checked against a throwaway SMTP server on localhost:
// invitations, password resets, the batched update digest and the
// day-before reminder.

const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startServer, registerUser, createTrip, client } = require('./helpers');

/** Minimal SMTP server that accepts everything and records it. */
const startSmtpSink = () => new Promise((resolve) => {
  const messages = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let current = null;
    socket.write('220 sink ESMTP\r\n');
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) break;
          current.raw = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          messages.push(current);
          current = null;
          socket.write('250 queued\r\n');
          continue;
        }
        const nl = buffer.indexOf('\r\n');
        if (nl === -1) break;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const cmd = line.toUpperCase();
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) socket.write('250 sink\r\n');
        else if (cmd.startsWith('MAIL FROM:')) { current = { from: line.slice(10).trim(), to: [] }; socket.write('250 ok\r\n'); }
        else if (cmd.startsWith('RCPT TO:')) { current.to.push(line.slice(8).trim()); socket.write('250 ok\r\n'); }
        else if (cmd === 'DATA') { inData = true; socket.write('354 go ahead\r\n'); }
        else if (cmd === 'QUIT') { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('250 ok\r\n');
      }
    });
  });
  server.listen(0, '127.0.0.1', () => resolve({
    port: server.address().port,
    messages,
    close: () => new Promise((r) => server.close(r)),
  }));
});

/** Decoded text of a recorded message (headers + quoted-printable body). */
const textOf = (message) => message.raw
  .replace(/=\r\n/g, '')
  .replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

const waitFor = async (predicate, ms = 5000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return predicate();
};

const mailEnv = (sink, extra = {}) => ({
  EMAIL_HOST: '127.0.0.1',
  EMAIL_PORT: String(sink.port),
  // Quoted on purpose: this is what `- EMAIL_FROM="Name <addr>"` in a compose
  // file delivers, and it must still produce a valid sender
  EMAIL_FROM: '"Traveler <no-reply@test.local>"',
  FRONTEND_URL: 'https://traveler.test',
  ...extra,
});

const activityForm = (name) => {
  const form = new FormData();
  form.append('name', name);
  form.append('date', '2026-08-02');
  return form;
};

test('sharing a trip emails the invitee', async () => {
  const sink = await startSmtpSink();
  const server = await startServer({ env: mailEnv(sink) });
  try {
    const owner = await registerUser(server.baseUrl, { name: 'Owner', email: 'mail-owner@test.local' });
    await registerUser(server.baseUrl, { name: 'Invitee', email: 'mail-invitee@test.local' });
    const tripId = await createTrip(owner.api, { name: 'Lisbon', start: '2026-08-01', end: '2026-08-10' });

    assert.equal((await owner.api.post(`/trips/${tripId}/share`, { email: 'mail-invitee@test.local', role: 'viewer' })).status, 200);
    assert.ok(await waitFor(() => sink.messages.length === 1), 'one email is sent');

    const [message] = sink.messages;
    assert.equal(message.from, '<no-reply@test.local>', 'sender survives the quoted env value');
    assert.deepEqual(message.to, ['<mail-invitee@test.local>']);
    const text = textOf(message);
    assert.match(text, /Subject: .*Lisbon/);
    assert.ok(text.includes(`https://traveler.test/trips/${tripId}`), 'links to the trip');
    assert.ok(text.includes('1 Aug 2026') && text.includes('10 Aug 2026'), 'dates are written day-first');
    assert.ok(!text.includes('example.com'), 'no placeholder images or links');
  } finally {
    await server.stop();
    await sink.close();
  }
});

test('a password reset email carries a working link and nothing else is revealed', async () => {
  const sink = await startSmtpSink();
  const server = await startServer({ env: mailEnv(sink) });
  try {
    await registerUser(server.baseUrl, { name: 'Forgetful', email: 'mail-reset@test.local' });
    const anonymous = client(server.baseUrl);

    // Case-insensitive like every other email lookup
    assert.equal((await anonymous.post('/auth/forgot-password', { email: 'MAIL-RESET@test.local' })).status, 200);
    assert.ok(await waitFor(() => sink.messages.length === 1));
    const text = textOf(sink.messages[0]);
    const link = text.match(/https:\/\/traveler\.test\/reset-password\/([0-9a-f]{64})/);
    assert.ok(link, 'reset link present');

    const reset = await anonymous.post(`/auth/reset-password/${link[1]}`, { password: 'new-secret', confirm_password: 'new-secret' });
    assert.equal(reset.status, 200);

    // Unknown address: same answer, no mail
    assert.equal((await anonymous.post('/auth/forgot-password', { email: 'nobody@test.local' })).status, 200);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(sink.messages.length, 1);
  } finally {
    await server.stop();
    await sink.close();
  }
});

test('trip updates are held for the batching window, then sent as one digest', async () => {
  const sink = await startSmtpSink();
  const setup = async (env) => {
    const server = await startServer({ env: mailEnv(sink, env) });
    const tag = Math.random().toString(36).slice(2, 8);
    const owner = await registerUser(server.baseUrl, { name: 'Owner', email: `digest-owner-${tag}@test.local` });
    await registerUser(server.baseUrl, { name: 'Member', email: `digest-member-${tag}@test.local` });
    const tripId = await createTrip(owner.api, { name: 'Digest Trip' });
    await owner.api.post(`/trips/${tripId}/share`, { email: `digest-member-${tag}@test.local`, role: 'viewer' });
    assert.ok(await waitFor(() => sink.messages.length > 0)); // the invitation
    sink.messages.length = 0;
    return { server, owner, tripId, member: `<digest-member-${tag}@test.local>` };
  };

  // 1) An hour-long window: frequent queue ticks must NOT flush it early
  const slow = await setup({ EMAIL_QUEUE_DURATION_MS: '3600000', EMAIL_PROCESS_INTERVAL_MS: '200' });
  try {
    assert.equal((await slow.owner.api.post(`/activities/trip/${slow.tripId}`, activityForm('Museum'))).status, 201);
    await new Promise((r) => setTimeout(r, 1500)); // several ticks
    assert.equal(sink.messages.length, 0, 'nothing is sent before the window has passed');
  } finally {
    await slow.server.stop();
  }

  // 2) A short window: both updates arrive together in one email
  const fast = await setup({ EMAIL_QUEUE_DURATION_MS: '1000', EMAIL_PROCESS_INTERVAL_MS: '200' });
  try {
    await fast.owner.api.post(`/activities/trip/${fast.tripId}`, activityForm('Museum'));
    await fast.owner.api.post(`/activities/trip/${fast.tripId}`, activityForm('Castle'));
    assert.ok(await waitFor(() => sink.messages.length >= 1, 8000), 'digest is sent once the window passed');
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(sink.messages.length, 1, 'one digest, not one email per change');

    const [digest] = sink.messages;
    assert.deepEqual(digest.to, [fast.member]);
    const text = textOf(digest);
    assert.ok(text.includes('Museum') && text.includes('Castle'));
    assert.ok(text.includes('https://traveler.test/profile'), 'footer points at the notification setting');
    assert.ok(!/\/(unsubscribe|privacy|terms)"/.test(text), 'no links to pages that do not exist');
  } finally {
    await fast.server.stop();
    await sink.close();
  }
});

test('the day-before reminder goes to every member who accepts emails', async () => {
  const sink = await startSmtpSink();
  const env = mailEnv(sink);
  const server = await startServer({ env });
  try {
    const owner = await registerUser(server.baseUrl, { name: 'Owner', email: 'remind-owner@test.local' });
    await registerUser(server.baseUrl, { name: 'Member', email: 'remind-member@test.local' });
    const tripId = await createTrip(owner.api, { name: 'Kyoto', start: '2026-08-01', end: '2026-08-10' });
    await owner.api.post(`/trips/${tripId}/share`, { email: 'remind-member@test.local', role: 'viewer' });
    // A trip starting another day, and an archived one starting tomorrow
    await createTrip(owner.api, { name: 'Later', start: '2026-09-01', end: '2026-09-05' });
    const archived = await createTrip(owner.api, { name: 'Archived', start: '2026-08-01', end: '2026-08-03' });
    await owner.api.patch(`/trips/${archived}/archive`, { archived: true });

    const first = new FormData();
    first.append('type', 'flight');
    first.append('from_location', 'Paris');
    first.append('to_location', 'Osaka');
    first.append('departure_date', '2026-08-01');
    first.append('departure_time_exact', '13:05');
    assert.equal((await owner.api.post(`/transportation/trip/${tripId}`, first)).status, 201);

    assert.ok(await waitFor(() => sink.messages.length >= 1)); // invitation
    sink.messages.length = 0;

    // Run the job as the scheduler would on 31 July, against the same database
    const script = `
      require('./utils/tripReminders').sendTripReminders(new Date('2026-07-31T08:00:00Z'))
        .then((n) => { console.log('SENT=' + n); setTimeout(() => process.exit(0), 1200); })
        .catch((e) => { console.error(e); process.exit(1); });`;
    const output = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', script], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, ...env, DB_PATH: server.dbPath, EMAIL_USER: '', EMAIL_PASS: '' },
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(out))));
    });
    assert.match(output, /SENT=2/);

    assert.ok(await waitFor(() => sink.messages.length === 2));
    const recipients = sink.messages.flatMap((m) => m.to).sort();
    assert.deepEqual(recipients, ['<remind-member@test.local>', '<remind-owner@test.local>']);
    const text = textOf(sink.messages[0]);
    assert.match(text, /Subject: .*Kyoto.*tomorrow/);
    assert.ok(text.includes('13:05'), 'shows the exact departure time');
    assert.ok(text.includes('1 Aug 2026'));
  } finally {
    await server.stop();
    await sink.close();
  }
});
