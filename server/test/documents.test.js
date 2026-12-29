// server/test/documents.test.js
// Covers document permissions, link documents, and the reference_id
// normalization regression (numeric JSON ids were stored as '3.0' and then
// never matched by the item detail queries).

const test = require('node:test');
const assert = require('node:assert');
const { startServer, registerUser, createTrip } = require('./helpers');

let server, owner, editor, outsider, tripA, tripB, activityId;

test.before(async () => {
  server = await startServer();
  owner = await registerUser(server.baseUrl, { name: 'Owner', email: 'docowner@test.local' });
  editor = await registerUser(server.baseUrl, { name: 'Editor', email: 'doceditor@test.local' });
  outsider = await registerUser(server.baseUrl, { name: 'Outsider', email: 'docoutsider@test.local' });

  tripA = await createTrip(owner.api, { name: 'Doc Trip' });
  tripB = await createTrip(outsider.api, { name: 'Outsider Trip' });
  await owner.api.post(`/trips/${tripA}/share`, { email: 'doceditor@test.local', role: 'editor' });

  const form = new FormData();
  form.append('name', 'Museum');
  form.append('date', '2026-08-02');
  const res = await owner.api.post(`/activities/trip/${tripA}`, form);
  activityId = res.data.activity.id;
});

test.after(async () => { await server.stop(); });

const makeLink = (api, refType, refId, extra = {}) =>
  api.post('/documents/link', {
    url: 'https://tickets.example.com/qr/abc',
    title: 'QR ticket',
    reference_type: refType,
    reference_id: refId,
    ...extra,
  });

// --- link documents ------------------------------------------------------

test('a link document is created and returned with its url', async () => {
  const res = await makeLink(owner.api, 'trip', tripA);
  assert.equal(res.status, 201);
  assert.equal(res.data.document.file_type, 'link');
  assert.equal(res.data.document.url, 'https://tickets.example.com/qr/abc');
});

test('link title falls back to the hostname', async () => {
  const res = await owner.api.post('/documents/link', {
    url: 'https://airline.example.com/boarding',
    reference_type: 'trip',
    reference_id: tripA,
  });
  assert.equal(res.data.document.file_name, 'airline.example.com');
});

test('non-http(s) and malformed urls are rejected', async () => {
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'not a url']) {
    const res = await owner.api.post('/documents/link', {
      url, reference_type: 'trip', reference_id: tripA,
    });
    assert.equal(res.status, 400, `${url} must be rejected`);
  }
});

test('REGRESSION: a numeric reference_id is stored so the item query still matches', async () => {
  // JSON sends ids as numbers; SQLite's TEXT column used to stringify the bound
  // double as '3.0', which no longer matched reference_id = '3'.
  const created = await makeLink(owner.api, 'activity', activityId);
  assert.equal(created.status, 201);
  assert.equal(created.data.document.reference_id, String(activityId));

  const detail = await owner.api.get(`/activities/${activityId}?tripId=${tripA}`);
  const found = detail.data.documents.find(d => d.id === created.data.document.id);
  assert.ok(found, 'link document must be visible on the activity it is attached to');
  assert.equal(found.url, 'https://tickets.example.com/qr/abc');
});

test('link documents have no file to download or view', async () => {
  const created = await makeLink(owner.api, 'trip', tripA);
  const id = created.data.document.id;
  assert.equal((await owner.api.get(`/documents/${id}/download`)).status, 400);
  assert.equal((await owner.api.get(`/documents/${id}/view`)).status, 400);
});

// --- permissions ---------------------------------------------------------

test('an outsider cannot attach a document to another trip', async () => {
  const res = await makeLink(outsider.api, 'trip', tripA);
  assert.equal(res.status, 403);
});

test('an outsider cannot delete a document from another trip', async () => {
  const created = await makeLink(owner.api, 'trip', tripA);
  const id = created.data.document.id;

  // Names their own trip to satisfy the route middleware
  const res = await outsider.api.delete(`/documents/${id}?tripId=${tripB}`);
  assert.equal(res.status, 403);

  assert.equal((await owner.api.get(`/documents/${id}`)).status, 200, 'document must survive');
});

test('personal documents are hidden from other trip members', async () => {
  const personal = await owner.api.post('/documents/link', {
    url: 'https://private.example.com/mine',
    title: 'My private booking',
    reference_type: 'activity',
    reference_id: activityId,
    is_personal: true,
  });
  assert.equal(personal.status, 201);
  const id = personal.data.document.id;

  // Editor is a legitimate member but must not see or fetch someone else's personal doc
  const detail = await editor.api.get(`/activities/${activityId}?tripId=${tripA}`);
  assert.ok(!detail.data.documents.some(d => d.id === id), 'personal doc must not be listed');
  assert.equal((await editor.api.get(`/documents/${id}`)).status, 403);

  // The owner still sees their own
  const ownDetail = await owner.api.get(`/activities/${activityId}?tripId=${tripA}`);
  assert.ok(ownDetail.data.documents.some(d => d.id === id));
});

test('uploaded documents are not readable from the static /uploads path', async () => {
  const res = await fetch(`${server.baseUrl}/uploads/documents/anything.pdf`);
  assert.equal(res.status, 403, 'document files must only be served through the API');
});

// --- updating a document (PUT /documents/:id) ------------------------------

test('another editor cannot turn someone else\'s personal document into a shared one', async () => {
  const personal = await makeLink(owner.api, 'trip', tripA, { is_personal: true, title: 'Passport scan' });
  const id = personal.data.document.id;

  // The editor has edit rights on the trip, which used to be all PUT checked
  const flip = await editor.api.put(`/documents/${id}?tripId=${tripA}`, { is_personal: false });
  assert.equal(flip.status, 403);
  assert.equal((await editor.api.get(`/documents/${id}`)).status, 403, 'still hidden from the editor');

  // Nor can they re-link it
  const relink = await editor.api.put(`/documents/${id}?tripId=${tripA}`, {
    reference_type: 'activity', reference_id: activityId,
  });
  assert.equal(relink.status, 403);

  // The uploader can share it
  const own = await owner.api.put(`/documents/${id}?tripId=${tripA}`, { is_personal: false });
  assert.equal(own.status, 200);
  assert.equal((await editor.api.get(`/documents/${id}`)).status, 200);
});

test('only the uploader can mark a shared document personal', async () => {
  const shared = await makeLink(owner.api, 'trip', tripA);
  const id = shared.data.document.id;

  const hide = await editor.api.put(`/documents/${id}?tripId=${tripA}`, { is_personal: true });
  assert.equal(hide.status, 403, 'an editor must not be able to hide a shared document from the trip');

  // Editors can still re-link shared documents
  const relink = await editor.api.put(`/documents/${id}?tripId=${tripA}`, {
    reference_type: 'activity', reference_id: activityId,
  });
  assert.equal(relink.status, 200);
  assert.equal(relink.data.document.reference_type, 'activity');
  assert.equal(relink.data.document.reference_id, String(activityId));
});

test('a document cannot be pointed at an item of another trip by sending half a reference', async () => {
  // The outsider owns trip B and an activity in it; activityId lives in trip A
  const form = new FormData();
  form.append('name', 'Outsider activity');
  form.append('date', '2026-08-02');
  const ownActivity = (await outsider.api.post(`/activities/trip/${tripB}`, form)).data.activity.id;
  const doc = (await makeLink(outsider.api, 'activity', ownActivity, { title: 'Phishing link' })).data.document;

  // Only reference_id: the stored type ('activity') is combined with the new
  // id and validated together, so trip A's activity is refused
  const idOnly = await outsider.api.put(`/documents/${doc.id}?tripId=${tripB}`, { reference_id: String(activityId) });
  assert.equal(idOnly.status, 400);

  // Only reference_type: 'trip' + an activity id is not a trip
  const typeOnly = await outsider.api.put(`/documents/${doc.id}?tripId=${tripB}`, { reference_type: 'trip' });
  assert.equal(typeOnly.status, 400);

  // Explicit pair into another trip
  const pair = await outsider.api.put(`/documents/${doc.id}?tripId=${tripB}`, {
    reference_type: 'trip', reference_id: tripA,
  });
  assert.equal(pair.status, 400);

  // Nothing changed, and trip A's activity does not list it
  const after = await outsider.api.get(`/documents/${doc.id}`);
  assert.equal(after.data.document.reference_id, String(ownActivity));
  const detail = await owner.api.get(`/activities/${activityId}?tripId=${tripA}`);
  assert.ok(!detail.data.documents.some(d => d.id === doc.id));

  // Moving it to the trip level of its own trip with one field still works
  // when the pair resolves: unlink = type 'trip' + the trip id
  const unlink = await outsider.api.put(`/documents/${doc.id}?tripId=${tripB}`, {
    reference_type: 'trip', reference_id: tripB,
  });
  assert.equal(unlink.status, 200);
});

// --- file names ---------------------------------------------------------------

test('an uploaded file keeps its accented and non-latin name', async () => {
  const name = 'Réservation hôtel 東京.pdf';
  const form = new FormData();
  form.append('reference_type', 'trip');
  form.append('reference_id', tripA);
  form.append('document', new Blob(['%PDF-1.4'], { type: 'application/pdf' }), name);
  const res = await owner.api.post('/documents', form);
  assert.equal(res.status, 201);
  assert.equal(res.data.document.file_name, name);

  const listed = (await owner.api.get(`/trips/${tripA}/documents`)).data.documents;
  assert.ok(listed.some((d) => d.file_name === name));
});

test('the repair migration fixes stored mis-decoded names and nothing else', async () => {
  const { repairName } = require('../db/migrations/017_repair_document_names.js');
  const asStoredBefore = (name) => Buffer.from(name, 'utf8').toString('latin1');

  for (const name of ['Réservation hôtel 東京.pdf', 'été à Paris.txt', 'Übernachtung – Köln.pdf']) {
    assert.equal(repairName(asStoredBefore(name)), name);
  }
  // Already-correct names, ASCII names and things that are not valid UTF-8
  // bytes are left exactly as they are
  for (const name of ['Réservation.pdf', '東京 ticket.pdf', 'naïve café.txt', 'boarding-pass.pdf', 'Ã.pdf', '']) {
    assert.equal(repairName(name), name);
  }
});

// --- viewers keep their own documents ------------------------------------------

test('a viewer can keep personal documents with the trip, but not shared ones', async () => {
  const viewer = await registerUser(server.baseUrl, { name: 'Viewer', email: 'docviewer@test.local' });
  await owner.api.post(`/trips/${tripA}/share`, { email: 'docviewer@test.local', role: 'viewer' });

  // Shared: still needs an editing role
  assert.equal((await makeLink(viewer.api, 'trip', tripA)).status, 403);
  const sharedFile = new FormData();
  sharedFile.append('reference_type', 'trip');
  sharedFile.append('reference_id', tripA);
  sharedFile.append('document', new Blob(['x'], { type: 'text/plain' }), 'shared.txt');
  assert.equal((await viewer.api.post('/documents', sharedFile)).status, 403);

  // Personal: allowed, as a link and as a file
  const link = await makeLink(viewer.api, 'activity', activityId, { is_personal: true, title: 'My ticket' });
  assert.equal(link.status, 201);
  const file = new FormData();
  file.append('reference_type', 'trip');
  file.append('reference_id', tripA);
  file.append('is_personal', 'true');
  file.append('document', new Blob(['my boarding pass'], { type: 'text/plain' }), 'boarding-pass.txt');
  const uploaded = await viewer.api.post('/documents', file);
  assert.equal(uploaded.status, 201);
  const id = uploaded.data.document.id;

  // Theirs alone
  assert.equal((await viewer.api.get(`/documents/${id}/view`)).status, 200);
  assert.equal((await owner.api.get(`/documents/${id}`)).status, 403);

  // They can re-link and delete what is theirs...
  const relink = await viewer.api.put(`/documents/${id}?tripId=${tripA}`, { reference_type: 'activity', reference_id: activityId });
  assert.equal(relink.status, 200);
  // ...but cannot publish it to the whole trip, nor touch shared documents
  assert.equal((await viewer.api.put(`/documents/${id}?tripId=${tripA}`, { is_personal: false })).status, 403);
  const shared = (await makeLink(owner.api, 'trip', tripA)).data.document;
  assert.equal((await viewer.api.delete(`/documents/${shared.id}?tripId=${tripA}`)).status, 403);
  assert.equal((await viewer.api.put(`/documents/${shared.id}?tripId=${tripA}`, { reference_type: 'activity', reference_id: activityId })).status, 403);

  assert.equal((await viewer.api.delete(`/documents/${id}?tripId=${tripA}`)).status, 200);
  assert.equal((await viewer.api.delete(`/documents/${link.data.document.id}?tripId=${tripA}`)).status, 200);
});
