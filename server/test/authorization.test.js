// server/test/authorization.test.js
//
// These tests pin down the authorization model. The recurring bug class in this
// codebase is a route resolving the trip from a client-supplied id (query/body)
// instead of from the resource being touched, which lets a user with rights on
// *their own* trip act on someone else's records by id.

const test = require('node:test');
const assert = require('node:assert');
const { startServer, registerUser, createTrip, client } = require('./helpers');

let server;
let owner;      // owns trip A
let outsider;   // owns their own trip B, no access to trip A
let viewer;     // viewer role on trip A
let tripA;
let tripB;

test.before(async () => {
  server = await startServer();

  owner = await registerUser(server.baseUrl, { name: 'Owner', email: 'owner@test.local' });
  outsider = await registerUser(server.baseUrl, { name: 'Outsider', email: 'outsider@test.local' });
  viewer = await registerUser(server.baseUrl, { name: 'Viewer', email: 'viewer@test.local' });

  tripA = await createTrip(owner.api, { name: 'Trip A' });
  tripB = await createTrip(outsider.api, { name: 'Trip B' });

  await owner.api.post(`/trips/${tripA}/share`, { email: 'viewer@test.local', role: 'viewer' });
});

test.after(async () => {
  await server.stop();
});

// --- helpers -------------------------------------------------------------

async function createActivity(api, tripId, name = 'Museum') {
  const form = new FormData();
  form.append('name', name);
  form.append('date', '2026-08-02');
  const res = await api.post(`/activities/trip/${tripId}`, form);
  assert.equal(res.status, 201, `activity create failed: ${JSON.stringify(res.data)}`);
  return res.data.activity.id;
}

// --- authentication ------------------------------------------------------

test('unauthenticated requests are rejected', async () => {
  const anon = client(server.baseUrl);
  assert.equal((await anon.get(`/trips/${tripA}`)).status, 401);
  assert.equal((await anon.get('/activities/1')).status, 401);
});

test('a token signed with the wrong secret is rejected', async () => {
  const jwt = require('jsonwebtoken');
  const forged = jwt.sign({ userId: owner.user.id }, 'not-the-real-secret');
  const res = await client(server.baseUrl, forged).get(`/trips/${tripA}`);
  assert.equal(res.status, 401);
});

// --- trip-level access ---------------------------------------------------

test('a non-member cannot read a trip', async () => {
  const res = await outsider.api.get(`/trips/${tripA}`);
  assert.equal(res.status, 403);
});

test('a member can read a trip', async () => {
  assert.equal((await viewer.api.get(`/trips/${tripA}`)).status, 200);
});

// --- cross-trip IDOR (the core regression) -------------------------------

test('an outsider cannot read an activity belonging to another trip', async () => {
  const activityId = await createActivity(owner.api, tripA);
  const res = await outsider.api.get(`/activities/${activityId}?tripId=${tripB}`);
  assert.equal(res.status, 403, 'activity of another trip must not be readable');
});

test('an outsider cannot update an activity by naming their own trip', async () => {
  const activityId = await createActivity(owner.api, tripA, 'Original');

  // The attacker has edit rights on tripB and passes that id to satisfy the
  // route middleware, while targeting a record that belongs to tripA.
  const form = new FormData();
  form.append('name', 'Hacked');
  form.append('date', '2026-08-02');
  const res = await outsider.api.put(`/activities/${activityId}?tripId=${tripB}`, form);
  assert.equal(res.status, 403);

  const check = await owner.api.get(`/activities/${activityId}?tripId=${tripA}`);
  assert.equal(check.data.activity.name, 'Original', 'record must be unchanged');
});

test('an outsider cannot delete an activity belonging to another trip', async () => {
  const activityId = await createActivity(owner.api, tripA, 'Keep me');

  const res = await outsider.api.delete(`/activities/${activityId}?tripId=${tripB}`);
  assert.equal(res.status, 403);

  const check = await owner.api.get(`/activities/${activityId}?tripId=${tripA}`);
  assert.equal(check.status, 200, 'record must still exist');
});

test('a viewer cannot modify trip content', async () => {
  const activityId = await createActivity(owner.api, tripA);
  const form = new FormData();
  form.append('name', 'Viewer edit');
  form.append('date', '2026-08-02');
  assert.equal((await viewer.api.put(`/activities/${activityId}?tripId=${tripA}`, form)).status, 403);
  assert.equal((await viewer.api.delete(`/activities/${activityId}?tripId=${tripA}`)).status, 403);
});

// --- brainstorm items are keyed by a sequential id --------------------------

test('an outsider cannot read a brainstorm item of another trip by id', async () => {
  const form = new FormData();
  form.append('type', 'note');
  form.append('title', 'Private idea');
  form.append('content', 'door code 4821');
  const created = await owner.api.post(`/brainstorm/trip/${tripA}`, form);
  assert.equal(created.status, 201);
  const itemId = created.data.item.id;

  const res = await outsider.api.get(`/brainstorm/${itemId}`);
  assert.equal(res.status, 403);
  assert.ok(!JSON.stringify(res.data).includes('4821'));

  // Members of the trip, viewers included, can read it
  assert.equal((await owner.api.get(`/brainstorm/${itemId}`)).status, 200);
  assert.equal((await viewer.api.get(`/brainstorm/${itemId}`)).status, 200);
});

// --- no user directory ------------------------------------------------------

test('there is no endpoint to search other users', async () => {
  const res = await outsider.api.get('/users/search?query=test');
  assert.equal(res.status, 404);
  assert.ok(!JSON.stringify(res.data).includes('owner@test.local'));
});

// --- unauthenticated previews ------------------------------------------------

test('link previews describe public share links only, never a private trip id', async () => {
  const anonymous = client(server.baseUrl);

  const priv = await anonymous.get('/oembed?url=' + encodeURIComponent(`https://app.example/trips/${tripA}`));
  assert.equal(priv.status, 404);
  assert.ok(!JSON.stringify(priv.data).includes('Trip A'));

  const share = await owner.api.post(`/trips/${tripA}/public-share`);
  const pub = await anonymous.get('/oembed?url=' + encodeURIComponent(`https://app.example/trip/public/${share.data.token}`));
  assert.equal(pub.status, 200);
  assert.equal(pub.data.title, 'Trip A');

  await owner.api.delete(`/trips/${tripA}/public-share`);
  const revoked = await anonymous.get('/oembed?url=' + encodeURIComponent(`https://app.example/trip/public/${share.data.token}`));
  assert.equal(revoked.status, 404);
});

test('a public share link shows the itinerary without notes or confirmation codes', async () => {
  const form = new FormData();
  form.append('name', 'Guesthouse');
  form.append('check_in', '2026-08-01');
  form.append('check_out', '2026-08-03');
  form.append('address', '1 Harbour Street');
  form.append('notes', 'Door code 4821, wifi: hunter2');
  form.append('confirmation_code', 'CONF-777');
  assert.equal((await owner.api.post(`/lodging/trip/${tripA}`, form)).status, 201);

  const share = await owner.api.post(`/trips/${tripA}/public-share`);
  const res = await client(server.baseUrl).get(`/trips/public/${share.data.token}`);
  assert.equal(res.status, 200);

  const guesthouse = res.data.lodging.find((l) => l.name === 'Guesthouse');
  assert.ok(guesthouse, 'the stay itself is listed');
  const raw = JSON.stringify(res.data);
  assert.ok(!raw.includes('4821') && !raw.includes('hunter2'), 'notes are not part of a public view');
  assert.ok(!raw.includes('CONF-777'), 'nor are confirmation codes');
  assert.ok(!raw.includes('@test.local'), 'nor member email addresses');

  await owner.api.delete(`/trips/${tripA}/public-share`);
});

test('deleting a trip removes its documents too', async () => {
  const Database = require('better-sqlite3');
  const tripId = await createTrip(owner.api, { name: 'Short-lived' });
  await owner.api.post('/documents/link', { url: 'https://example.com/a', reference_type: 'trip', reference_id: tripId });
  const act = await createActivity(owner.api, tripId, 'With a doc');
  await owner.api.post('/documents/link', { url: 'https://example.com/b', reference_type: 'activity', reference_id: act });

  const db = new Database(server.dbPath, { readonly: true });
  const count = () => db.prepare('SELECT COUNT(*) AS c FROM documents WHERE trip_id = ?').get(tripId).c;
  assert.equal(count(), 2);
  assert.equal((await owner.api.delete(`/trips/${tripId}`)).status, 200);
  assert.equal(count(), 0, 'no orphaned document rows');
  db.close();
});

// --- leaving a trip, handing it over -------------------------------------------

test('a member can leave a trip; the owner cannot', async () => {
  const guest = await registerUser(server.baseUrl, { name: 'Guest', email: 'leaver@test.local' });
  const tripId = await createTrip(owner.api, { name: 'Leavable' });
  await owner.api.post(`/trips/${tripId}/share`, { email: 'leaver@test.local', role: 'viewer' });

  assert.equal((await owner.api.delete(`/trips/${tripId}/members/me`)).status, 400, 'the owner has to hand over or delete');
  assert.equal((await outsider.api.delete(`/trips/${tripId}/members/me`)).status, 403);

  assert.equal((await guest.api.delete(`/trips/${tripId}/members/me`)).status, 200);
  assert.equal((await guest.api.get(`/trips/${tripId}`)).status, 403);
  const members = (await owner.api.get(`/trips/${tripId}`)).data.members;
  assert.deepEqual(members.map((m) => m.id), [owner.user.id]);
});

test('the owner can hand a trip over to another member', async () => {
  const heir = await registerUser(server.baseUrl, { name: 'Heir', email: 'heir@test.local' });
  const tripId = await createTrip(owner.api, { name: 'Handed over' });
  await owner.api.post(`/trips/${tripId}/share`, { email: 'heir@test.local', role: 'viewer' });

  // Only the owner, only to a member
  assert.equal((await heir.api.put(`/trips/${tripId}/owner`, { user_id: heir.user.id })).status, 403);
  assert.equal((await owner.api.put(`/trips/${tripId}/owner`, { user_id: outsider.user.id })).status, 404);

  assert.equal((await owner.api.put(`/trips/${tripId}/owner`, { user_id: heir.user.id })).status, 200);

  const data = (await heir.api.get(`/trips/${tripId}`)).data;
  assert.equal(data.trip.owner_id, heir.user.id);
  const roles = Object.fromEntries(data.members.map((m) => [m.id, m.role]));
  assert.equal(roles[heir.user.id], 'owner');
  assert.equal(roles[owner.user.id], 'editor', 'the previous owner stays as an editor');

  // Owner-only actions moved with the ownership
  assert.equal((await owner.api.delete(`/trips/${tripId}`)).status, 403);
  assert.equal((await owner.api.delete(`/trips/${tripId}/members/me`)).status, 200, 'and can now leave');
  assert.equal((await heir.api.delete(`/trips/${tripId}`)).status, 200);
});
