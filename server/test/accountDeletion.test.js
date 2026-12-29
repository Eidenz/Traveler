// server/test/accountDeletion.test.js
// Deleting an account removes that person's own things. It must not take
// shared content out of trips that belong to other people.

const test = require('node:test');
const assert = require('node:assert');
const { startServer, registerUser, createTrip } = require('./helpers');

let server;

test.before(async () => { server = await startServer(); });
test.after(async () => { await server.stop(); });

const note = (title) => {
  const form = new FormData();
  form.append('type', 'note');
  form.append('title', title);
  return form;
};

test('deleting an account keeps the shared content it touched in other people\'s trips', async () => {
  const owner = await registerUser(server.baseUrl, { name: 'Owner', email: 'del-owner@test.local' });
  const leaver = await registerUser(server.baseUrl, { name: 'Leaver', email: 'del-leaver@test.local' });
  const tripId = await createTrip(owner.api, { name: 'Shared Trip' });
  await owner.api.post(`/trips/${tripId}/share`, { email: 'del-leaver@test.local', role: 'editor' });

  // Owner's checklist; the leaver ticks one item (which stamps updated_by)
  const list = (await owner.api.post(`/checklists/trip/${tripId}`, { name: 'Packing' })).data.checklist;
  const passport = (await owner.api.post(`/checklists/${list.id}/items`, { description: 'Passport' })).data.item;
  await owner.api.post(`/checklists/${list.id}/items`, { description: 'Charger' });
  const tick = await leaver.api.patch(`/checklists/items/${passport.id}/user-status?tripId=${tripId}`, { status: 'checked' });
  assert.equal(tick.status, 200);

  // Content the leaver created in the owner's trip
  const theirList = (await leaver.api.post(`/checklists/trip/${tripId}`, { name: 'Leaver shared list' })).data.checklist;
  await leaver.api.post(`/checklists/${theirList.id}/items`, { description: 'Adapter' });
  const personal = (await leaver.api.post(`/checklists/trip/${tripId}`, { name: 'Leaver private list', is_personal: true })).data.checklist;
  assert.equal((await leaver.api.post(`/brainstorm/trip/${tripId}`, note('Leaver idea'))).status, 201);
  const group = await leaver.api.post(`/brainstorm/trip/${tripId}/groups`, { title: 'Leaver group' });
  assert.equal(group.status, 201);

  // A trip the leaver owns goes away with them
  const ownTrip = await createTrip(leaver.api, { name: 'Leaver own trip' });
  await leaver.api.post(`/trips/${ownTrip}/share`, { email: 'del-owner@test.local', role: 'viewer' });

  const del = await leaver.api.delete('/users/account', { password: 'secret123' });
  assert.equal(del.status, 200);

  // --- the owner's trip is intact -----------------------------------------
  const items = (await owner.api.get(`/checklists/${list.id}`)).data.items;
  assert.deepEqual(items.map((i) => i.description).sort(), ['Charger', 'Passport'],
    'an item the deleted user last ticked must survive');
  const ticked = items.find((i) => i.description === 'Passport');
  assert.equal(ticked.updated_by, null);
  assert.equal(ticked.user_statuses.length, 0, 'their own tick is gone with them');

  const lists = (await owner.api.get(`/checklists/trip/${tripId}`)).data.checklists;
  const kept = lists.find((c) => c.id === theirList.id);
  assert.ok(kept, 'a shared list they created stays in the trip');
  assert.equal(kept.created_by, owner.user.id, 'and now belongs to the trip owner');
  assert.equal((await owner.api.get(`/checklists/${theirList.id}`)).data.items.length, 1);
  assert.ok(!lists.some((c) => c.id === personal.id), 'their personal list is theirs and is removed');

  const ideas = (await owner.api.get(`/brainstorm/trip/${tripId}`)).data.items;
  assert.ok(ideas.some((i) => i.title === 'Leaver idea'), 'their brainstorm idea stays');
  const groups = (await owner.api.get(`/brainstorm/trip/${tripId}/groups`)).data.groups;
  assert.ok(groups.some((g) => g.title === 'Leaver group'), 'their brainstorm group stays');

  const members = (await owner.api.get(`/trips/${tripId}`)).data.members;
  assert.deepEqual(members.map((m) => m.id), [owner.user.id]);

  // --- their own things are gone -------------------------------------------
  assert.equal((await owner.api.get(`/trips/${ownTrip}`)).status, 403, 'their own trip is deleted');
  assert.equal((await leaver.api.get('/auth/me')).status, 401, 'their session no longer works');
  const login = await owner.api.post('/auth/login', { email: 'del-leaver@test.local', password: 'secret123' });
  assert.equal(login.status, 400);
});

test('account deletion still requires the right password', async () => {
  const user = await registerUser(server.baseUrl, { name: 'Careful', email: 'del-careful@test.local' });
  assert.equal((await user.api.delete('/users/account', { password: 'wrong-password' })).status, 400);
  // The shape the old client sent by mistake ({password: {password}}) is a
  // validation error, not a server error
  const nested = await user.api.delete('/users/account', { password: { password: 'secret123' } });
  assert.equal(nested.status, 400);
  assert.equal((await user.api.get('/auth/me')).status, 200);
});
