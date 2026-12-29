// server/test/realtime.test.js
// The live channel: who may push events into a trip's room, who keeps
// receiving them, and whether presence follows reality.

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { startServer, registerUser, createTrip } = require('./helpers');

// socket.io-client is a client-side dependency; reuse the client workspace's copy
const { io } = require(path.join(__dirname, '..', '..', 'client', 'node_modules', 'socket.io-client'));

let server, owner, editor, viewer, tripId;
const sockets = [];

const connect = (token) => new Promise((resolve, reject) => {
  const socket = io(server.baseUrl, { auth: { token }, transports: ['websocket'] });
  sockets.push(socket);
  socket.on('connect', () => resolve(socket));
  socket.on('connect_error', reject);
  setTimeout(() => reject(new Error('socket connect timeout')), 5000);
});

/** Join a trip room; resolves with the presence roster the server answers with. */
const join = (socket, id) => new Promise((resolve) => {
  socket.once('room:members', resolve);
  socket.emit('trip:join', id);
});

/** Resolve with the first payload of `event`, or null if none arrives in time. */
const next = (socket, event, ms = 700) => new Promise((resolve) => {
  const timer = setTimeout(() => { socket.off(event, onEvent); resolve(null); }, ms);
  const onEvent = (payload) => { clearTimeout(timer); resolve({ payload }); };
  socket.once(event, onEvent);
});

const activityForm = (name) => {
  const form = new FormData();
  form.append('name', name);
  form.append('date', '2026-08-02');
  return form;
};

test.before(async () => {
  server = await startServer();
  owner = await registerUser(server.baseUrl, { name: 'Owner', email: 'rt-owner@test.local' });
  editor = await registerUser(server.baseUrl, { name: 'Editor', email: 'rt-editor@test.local' });
  viewer = await registerUser(server.baseUrl, { name: 'Viewer', email: 'rt-viewer@test.local' });
  tripId = await createTrip(owner.api, { name: 'Realtime Trip' });
  await owner.api.post(`/trips/${tripId}/share`, { email: 'rt-editor@test.local', role: 'editor' });
  await owner.api.post(`/trips/${tripId}/share`, { email: 'rt-viewer@test.local', role: 'viewer' });
});

test.after(async () => {
  sockets.forEach((s) => s.disconnect());
  await server.stop();
});

test('clients cannot inject trip-data events; only the server broadcasts them', async () => {
  const ownerSocket = await connect(owner.token);
  const editorSocket = await connect(editor.token);
  await join(ownerSocket, tripId);
  await join(editorSocket, tripId);

  // Even an editor's hand-made event is not forwarded...
  const forged = next(ownerSocket, 'transport:updated');
  editorSocket.emit('transport:update', { tripId, transport: { id: 1, departure_time_exact: '23:59' } });
  assert.equal(await forged, null, 'a client-made transport:updated must not reach other members');

  // ...while a real write is broadcast by the server
  const real = next(ownerSocket, 'activity:created', 3000);
  const created = await editor.api.post(`/activities/trip/${tripId}`, activityForm('Real activity'));
  assert.equal(created.status, 201);
  const received = await real;
  assert.ok(received, 'members receive the server broadcast');
  assert.equal(received.payload.name, 'Real activity');

  ownerSocket.disconnect();
  editorSocket.disconnect();
});

test('a delete is broadcast by the server with a numeric id', async () => {
  const ownerSocket = await connect(owner.token);
  await join(ownerSocket, tripId);

  const created = await editor.api.post(`/activities/trip/${tripId}`, activityForm('To delete'));
  const id = created.data.activity.id;

  const deleted = next(ownerSocket, 'activity:deleted', 3000);
  assert.equal((await editor.api.delete(`/activities/${id}?tripId=${tripId}`)).status, 200);
  const received = await deleted;
  assert.ok(received, 'delete is broadcast without any client relay');
  // Clients match with ===; a string id from the URL would never match
  assert.strictEqual(received.payload, id);

  ownerSocket.disconnect();
});

test('a viewer cannot relay brainstorm events, an editor can', async () => {
  const ownerSocket = await connect(owner.token);
  const editorSocket = await connect(editor.token);
  const viewerSocket = await connect(viewer.token);
  await join(ownerSocket, tripId);
  await join(editorSocket, tripId);
  await join(viewerSocket, tripId);

  const fromViewer = next(ownerSocket, 'brainstorm:updated');
  viewerSocket.emit('brainstorm:update', { tripId, item: { id: 1, title: 'forged by viewer' } });
  assert.equal(await fromViewer, null, 'read-only members must not be able to push board changes');

  const fromEditor = next(ownerSocket, 'brainstorm:updated', 3000);
  editorSocket.emit('brainstorm:update', { tripId, item: { id: 1, title: 'edited' } });
  const received = await fromEditor;
  assert.ok(received);
  assert.equal(received.payload.title, 'edited');

  [ownerSocket, editorSocket, viewerSocket].forEach((s) => s.disconnect());
});

test('closing a connection removes the user from the presence list', async () => {
  const ownerSocket = await connect(owner.token);
  const viewerSocket = await connect(viewer.token);
  await join(ownerSocket, tripId);
  await join(viewerSocket, tripId);

  const left = next(ownerSocket, 'user:left', 3000);
  viewerSocket.disconnect(); // tab closed / network dropped: no explicit trip:leave
  const received = await left;
  assert.ok(received, 'the others are told');
  assert.equal(received.payload.userId, viewer.user.id);

  // A newcomer's roster no longer lists them
  const editorSocket = await connect(editor.token);
  const roster = await join(editorSocket, tripId);
  assert.ok(!roster.some((m) => m.userId === viewer.user.id), 'no ghost in the roster');

  ownerSocket.disconnect();
  editorSocket.disconnect();
});

test('a second tab of the same user keeps them present when the first closes', async () => {
  const ownerSocket = await connect(owner.token);
  const tabA = await connect(viewer.token);
  const tabB = await connect(viewer.token);
  await join(ownerSocket, tripId);
  await join(tabA, tripId);
  await join(tabB, tripId);

  const left = next(ownerSocket, 'user:left');
  tabA.disconnect();
  assert.equal(await left, null, 'still online through the other tab');

  const gone = next(ownerSocket, 'user:left', 3000);
  tabB.disconnect();
  assert.ok(await gone, 'gone once the last tab closes');

  ownerSocket.disconnect();
});

test('a member removed from the trip stops receiving its events', async () => {
  const leaver = await registerUser(server.baseUrl, { name: 'Leaver', email: 'rt-leaver@test.local' });
  await owner.api.post(`/trips/${tripId}/share`, { email: 'rt-leaver@test.local', role: 'editor' });

  const ownerSocket = await connect(owner.token);
  const leaverSocket = await connect(leaver.token);
  await join(ownerSocket, tripId);
  await join(leaverSocket, tripId);

  const revoked = next(leaverSocket, 'trip:access-revoked', 3000);
  const ownerSeesLeave = next(ownerSocket, 'user:left', 3000);
  assert.equal((await owner.api.delete(`/trips/${tripId}/members/${leaver.user.id}`)).status, 200);
  assert.deepEqual((await revoked)?.payload, { tripId }, 'the removed member is told');
  assert.ok(await ownerSeesLeave, 'and disappears from presence');

  // Events of the trip no longer reach them — these carry confirmation codes
  const leaked = next(leaverSocket, 'activity:created');
  const form = activityForm('After removal');
  form.append('confirmation_code', 'SECRET-123');
  assert.equal((await owner.api.post(`/activities/trip/${tripId}`, form)).status, 201);
  assert.equal(await leaked, null);

  // And they cannot relay into it any more
  const relayed = next(ownerSocket, 'brainstorm:created');
  leaverSocket.emit('brainstorm:create', { tripId, item: { id: 99, title: 'from a former member' } });
  assert.equal(await relayed, null);

  ownerSocket.disconnect();
  leaverSocket.disconnect();
});
