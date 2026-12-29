// server/test/emailLanguage.test.js
// Emails are written in the language their recipient uses the app in: the
// one the client reports (at sign-up, and whenever it is switched).

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { startServer, registerUser, createTrip, client } = require('./helpers');
const { startSmtpSink, textOf, waitFor } = require('./smtpSink');

const withMail = async (extra, run) => {
  const sink = await startSmtpSink();
  const env = {
    EMAIL_HOST: '127.0.0.1',
    EMAIL_PORT: String(sink.port),
    EMAIL_FROM: 'Traveler <no-reply@test.local>',
    FRONTEND_URL: 'https://traveler.test',
    EMAIL_VERIFICATION: 'off',
    ...extra,
  };
  const server = await startServer({ env });
  try {
    await run({ sink, server, env });
  } finally {
    await server.stop();
    await sink.close();
  }
};

const mailTo = (sink, address) => sink.messages.filter((m) => m.to.includes(`<${address}>`)).map(textOf);

// What the reader sees: without the HTML comments that structure a template
const visible = (html) => html.replace(/<!--[\s\S]*?-->/g, '');

test('the language is recorded at sign-up and when the app reports a change', async () => {
  const server = await startServer();
  try {
    const anna = await registerUser(server.baseUrl, { name: 'Anna', email: 'lang-anna@test.local', language: 'fr-FR' });
    assert.equal(anna.user.language, 'fr', 'regional codes come down to the language');
    const ben = await registerUser(server.baseUrl, { name: 'Ben', email: 'lang-ben@test.local' });
    assert.equal(ben.user.language, null, 'nothing is assumed for an older client');

    // First report from a device: recorded only because there was none
    let res = await ben.api.put('/users/language', { language: 'fr', if_unset: true });
    assert.equal(res.status, 200);
    assert.equal(res.data.language, 'fr');
    // Another device merely signing in does not override it
    res = await ben.api.put('/users/language', { language: 'en', if_unset: true });
    assert.equal(res.data.language, 'fr');
    // An explicit switch does
    res = await ben.api.put('/users/language', { language: 'en' });
    assert.equal(res.data.language, 'en');

    // A language the emails do not exist in falls back to English
    assert.equal((await ben.api.put('/users/language', { language: 'de' })).data.language, 'en');
    assert.equal((await ben.api.put('/users/language', {})).status, 400);
    assert.equal((await ben.api.put('/users/language', { language: { $ne: 1 } })).status, 400);
    assert.equal((await client(server.baseUrl).put('/users/language', { language: 'fr' })).status, 401);

    // Signing in tells the client what is on record
    const login = await client(server.baseUrl).post('/auth/login', { email: 'lang-anna@test.local', password: 'secret123' });
    assert.equal(login.data.user.language, 'fr');
    assert.equal((await anna.api.get('/users/profile')).data.user.language, 'fr');
  } finally {
    await server.stop();
  }
});

test('invitations and password resets follow the recipient, not the sender', async () => {
  await withMail({}, async ({ sink, server }) => {
    const owner = await registerUser(server.baseUrl, { name: 'Owner', email: 'fr-owner@test.local' });
    await registerUser(server.baseUrl, { name: 'Amélie', email: 'fr-amelie@test.local', language: 'fr' });
    await registerUser(server.baseUrl, { name: 'Edward', email: 'fr-edward@test.local', language: 'en' });
    const tripId = await createTrip(owner.api, { name: 'Lisbonne', start: '2026-08-01', end: '2026-08-10' });

    await owner.api.post(`/trips/${tripId}/share`, { email: 'fr-amelie@test.local', role: 'viewer' });
    await owner.api.post(`/trips/${tripId}/share`, { email: 'fr-edward@test.local', role: 'editor' });
    assert.ok(await waitFor(() => sink.messages.length === 2));

    const [french] = mailTo(sink, 'fr-amelie@test.local');
    assert.match(french, /Subject: Owner a partagé le voyage « Lisbonne » avec vous !/);
    assert.ok(french.includes('<html lang="fr">'));
    assert.ok(french.includes('Bonjour Amélie,'));
    assert.ok(french.includes('du 1 août 2026 au 10 août 2026'), 'dates are written the French way');
    assert.ok(french.includes('Lecteur (Peut seulement consulter le voyage)'));
    assert.ok(french.includes(`https://traveler.test/trips/${tripId}`));
    assert.ok(!/Great news|Hello |View\s+Trip Details/.test(visible(french)), 'no English left in it');

    const [english] = mailTo(sink, 'fr-edward@test.local');
    assert.match(english, /Subject: Owner shared the trip "Lisbonne" with you!/);
    assert.ok(english.includes('Hello Edward,'));
    assert.ok(english.includes('1 Aug 2026') && english.includes('Editor (Can edit trip details)'));

    // Password reset: by the account's language, and it follows a switch
    sink.messages.length = 0;
    const anonymous = client(server.baseUrl);
    await anonymous.post('/auth/forgot-password', { email: 'fr-amelie@test.local' });
    assert.ok(await waitFor(() => sink.messages.length === 1));
    let reset = textOf(sink.messages[0]);
    assert.match(reset, /Subject: Réinitialisez votre mot de passe Traveler/);
    assert.ok(reset.includes('Réinitialiser le mot de passe'));
    assert.match(reset, /https:\/\/traveler\.test\/reset-password\/[0-9a-f]{64}/);

    sink.messages.length = 0;
    await owner.api.put('/users/language', { language: 'fr' });
    await anonymous.post('/auth/forgot-password', { email: 'fr-owner@test.local' });
    assert.ok(await waitFor(() => sink.messages.length === 1));
    reset = textOf(sink.messages[0]);
    assert.match(reset, /Subject: Réinitialisez votre mot de passe Traveler/);
  });
});

test('the confirmation email comes in the language of the sign-up page', async () => {
  await withMail({ EMAIL_VERIFICATION: 'on' }, async ({ sink, server }) => {
    await registerUser(server.baseUrl, { name: 'Chloé', email: 'fr-chloe@test.local', language: 'fr' });
    await registerUser(server.baseUrl, { name: 'Dan', email: 'fr-dan@test.local' });
    assert.ok(await waitFor(() => sink.messages.length === 2));

    const [french] = mailTo(sink, 'fr-chloe@test.local');
    assert.match(french, /Subject: Confirmez votre adresse e-mail pour Traveler/);
    assert.ok(french.includes("Confirmer l'adresse e-mail"));
    assert.match(french, /https:\/\/traveler\.test\/verify-email\/[0-9a-f]{64}/);

    const [english] = mailTo(sink, 'fr-dan@test.local');
    assert.match(english, /Subject: Confirm your email address/);
  });
});

test('one digest per reader, each in their own language', async () => {
  await withMail({ EMAIL_QUEUE_DURATION_MS: '1000', EMAIL_PROCESS_INTERVAL_MS: '200' }, async ({ sink, server }) => {
    const owner = await registerUser(server.baseUrl, { name: 'Owner', email: 'dg-owner@test.local' });
    await registerUser(server.baseUrl, { name: 'Fanny', email: 'dg-fanny@test.local', language: 'fr' });
    await registerUser(server.baseUrl, { name: 'Greg', email: 'dg-greg@test.local' });
    const tripId = await createTrip(owner.api, { name: 'Porto' });
    await owner.api.post(`/trips/${tripId}/share`, { email: 'dg-fanny@test.local', role: 'viewer' });
    await owner.api.post(`/trips/${tripId}/share`, { email: 'dg-greg@test.local', role: 'viewer' });
    assert.ok(await waitFor(() => sink.messages.length === 2)); // the invitations
    sink.messages.length = 0;

    const activity = new FormData();
    activity.append('name', 'Musée');
    activity.append('date', '2026-08-02');
    assert.equal((await owner.api.post(`/activities/trip/${tripId}`, activity)).status, 201);
    const flight = new FormData();
    flight.append('type', 'Flight');
    flight.append('from_location', 'Paris');
    flight.append('to_location', 'Porto');
    flight.append('departure_date', '2026-08-01');
    assert.equal((await owner.api.post(`/transportation/trip/${tripId}`, flight)).status, 201);

    assert.ok(await waitFor(() => sink.messages.length === 2, 8000), 'one digest each');

    const [french] = mailTo(sink, 'dg-fanny@test.local');
    assert.match(french, /Subject: 2 nouveautés sur le voyage « Porto »/);
    assert.match(french, /2 nouveautés\s/);
    assert.ok(french.includes('2 août 2026') && french.includes('1 août 2026'), 'dates in French');
    assert.ok(french.includes('Ajoutée par Owner') && french.includes('Ajouté par Owner'));
    assert.match(french, /Vol\s/, 'transport type is translated');
    assert.ok(french.includes('Désactiver ces e-mails dans votre profil'));
    assert.ok(!/Added by|Here's what's new|Activities|Transportation/.test(visible(french)));

    const [english] = mailTo(sink, 'dg-greg@test.local');
    assert.match(english, /Subject: 2 updates on trip "Porto"/);
    assert.ok(english.includes('2 Aug 2026') && english.includes('Added by Owner'));
    assert.match(english, /Flight\s/);
  });
});

test('the day-before reminder is written per member', async () => {
  await withMail({}, async ({ sink, server, env }) => {
    const owner = await registerUser(server.baseUrl, { name: 'Owner', email: 'rm-owner@test.local' });
    await registerUser(server.baseUrl, { name: 'Hélène', email: 'rm-helene@test.local', language: 'fr' });
    const tripId = await createTrip(owner.api, { name: 'Kyoto', start: '2026-08-01', end: '2026-08-10' });
    await owner.api.post(`/trips/${tripId}/share`, { email: 'rm-helene@test.local', role: 'viewer' });
    const flight = new FormData();
    flight.append('type', 'Flight');
    flight.append('from_location', 'Paris');
    flight.append('to_location', 'Osaka');
    flight.append('departure_date', '2026-08-01');
    assert.equal((await owner.api.post(`/transportation/trip/${tripId}`, flight)).status, 201);
    assert.ok(await waitFor(() => sink.messages.length >= 1)); // invitation
    sink.messages.length = 0;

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

    const [french] = mailTo(sink, 'rm-helene@test.local');
    assert.match(french, /Subject: Rappel : votre voyage « Kyoto » commence demain !/);
    assert.ok(french.includes('du 1 août 2026 au 10 août 2026'));
    assert.match(french, /Vol pour /, 'the transport line reads in French');
    assert.ok(french.includes('Matin'), 'a departure without a time says so in French');
    assert.ok(french.includes('Conseils de dernière minute'));
    assert.ok(!/Last-Minute|Hello |tomorrow|Check-in/.test(visible(french)));

    const [english] = mailTo(sink, 'rm-owner@test.local');
    assert.match(english, /Subject: Reminder: Your trip to Kyoto starts tomorrow!/);
    assert.match(english, /Flight to /);
    assert.ok(english.includes('1 Aug 2026') && english.includes('Morning'));
  });
});

test('a translated template keeps the structure and the variables of the original', () => {
  const dir = path.join(__dirname, '..', 'email-templates');
  // Every email the server sends
  const names = ['password-reset-template', 'email-verification-template', 'trip-invitation-template',
    'trip-reminder-template', 'trip-update-batched-template'];
  const variables = (html) => (html.match(/\{\{[^}]+\}\}/g) || []).map((v) => v.replace(/\s+/g, ' ')).sort();
  const tags = (html) => (html.match(/<\/?[a-zA-Z][a-zA-Z0-9]*/g) || []).join(' ');
  const styles = (html) => (html.match(/<style[\s\S]*?<\/style>/) || [''])[0];

  for (const language of fs.readdirSync(dir).filter((entry) => fs.statSync(path.join(dir, entry)).isDirectory())) {
    for (const name of names) {
      const original = fs.readFileSync(path.join(dir, `${name}.html`), 'utf8');
      const file = path.join(dir, language, `${name}.html`);
      assert.ok(fs.existsSync(file), `${language}/${name}.html exists`);
      const translated = fs.readFileSync(file, 'utf8');
      assert.deepEqual(variables(translated), variables(original), `${language}/${name}: same {{variables}}`);
      assert.equal(tags(translated), tags(original), `${language}/${name}: same markup`);
      assert.equal(styles(translated), styles(original), `${language}/${name}: same styles`);
    }
  }
});
