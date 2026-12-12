import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

const BASE = 'http://localhost:3000';
const DB_PATH = path.resolve(process.cwd(), 'data/justevent.db');

async function req(urlPath, { method = 'GET', token, body } = {}) {
  const headers = { 'X-Requested-With': 'JustEvent' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, headers: res.headers, json };
}

async function run() {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const email1 = `regtest-p1-${suffix}@example.com`;
  const email2 = `regtest-p2-${suffix}@example.com`;
  const password = 'Password123!';
  const eventId = 'demo-evt-national-hackathon-2026';

  const db = new DatabaseSync(DB_PATH);
  let user1Id = null;
  let user2Id = null;

  try {
    console.log('Step 1-2: Create Participant 1 account & sign in...');
    const reg1 = await req('/api/auth/register', {
      method: 'POST',
      body: { fullName: 'Persistence Tester One', email: email1, password, role: 'participant' },
    });
    assert.equal(reg1.status, 201);
    user1Id = reg1.json.user.id;
    let token1 = reg1.json.token;

    // Verify no-store cache headers on API endpoints
    const preEv = await req(`/api/events/public/${eventId}`, { token: token1 });
    assert.equal(preEv.status, 200);
    assert.ok(
      (preEv.headers.get('cache-control') || '').includes('no-store'),
      'Expected Cache-Control: no-store on /api/events/public/:id',
    );
    const initialConfirmed = preEv.json.event.confirmedCount;
    assert.equal(preEv.json.event.myRegistration, null);

    console.log('Step 3-4: Register for event & confirm DB record exists...');
    const created = await req(`/api/events/${eventId}/register`, { method: 'POST', token: token1 });
    assert.equal(created.status, 201);
    const registrationId = created.json.registration.id;
    assert.equal(created.json.registration.status, 'confirmed');
    assert.ok(created.json.registration.qrToken);

    const dbRow = db
      .prepare('SELECT id, event_id, participant_id, status FROM registrations WHERE id = ?')
      .get(registrationId);
    assert.ok(dbRow, 'Expected registration row in database');
    assert.equal(dbRow.participant_id, user1Id);
    assert.equal(dbRow.event_id, eventId);
    assert.equal(dbRow.status, 'confirmed');

    console.log('Step 5-8: Open My Registrations & verify persistence across refresh...');
    const mine1 = await req('/api/registrations/mine', { token: token1 });
    assert.equal(mine1.status, 200);
    assert.ok((mine1.headers.get('cache-control') || '').includes('no-store'));
    const foundMine = mine1.json.registrations.find((r) => r.id === registrationId);
    assert.ok(foundMine, 'Event must appear in My Registrations');
    assert.equal(foundMine.event.id, eventId);
    assert.ok(foundMine.event.title);
    assert.ok(foundMine.event.venue);
    assert.ok(foundMine.qrToken);

    console.log('Step 9-10: Check Discover Events & Event Details reflect Registered state...');
    const discover1 = await req('/api/events/public', { token: token1 });
    assert.equal(discover1.status, 200);
    const discoverEv = discover1.json.events.find((e) => e.id === eventId);
    assert.ok(discoverEv?.myRegistration);
    assert.equal(discoverEv.myRegistration.status, 'confirmed');
    assert.equal(discoverEv.confirmedCount, initialConfirmed + 1);

    const detail1 = await req(`/api/events/public/${eventId}`, { token: token1 });
    assert.equal(detail1.status, 200);
    assert.equal(detail1.json.event.myRegistration?.status, 'confirmed');

    console.log('Step 11-12: Log out, log back in, confirm registration persists...');
    const logout1 = await req('/api/auth/logout', { method: 'POST', token: token1 });
    assert.equal(logout1.status, 200);
    const afterLogout = await req('/api/registrations/mine', { token: token1 });
    assert.equal(afterLogout.status, 401);

    const login1 = await req('/api/auth/login', {
      method: 'POST',
      body: { email: email1, password },
    });
    assert.equal(login1.status, 200);
    token1 = login1.json.token;

    const mineAfterRelogin = await req('/api/registrations/mine', { token: token1 });
    assert.equal(mineAfterRelogin.status, 200);
    assert.ok(mineAfterRelogin.json.registrations.some((r) => r.id === registrationId && r.status === 'confirmed'));

    console.log('Step 13-14: Attempt duplicate & concurrent registrations -> must fail with 409 and 0 duplicates...');
    const [dupA, dupB] = await Promise.all([
      req(`/api/events/${eventId}/register`, { method: 'POST', token: token1 }),
      req(`/api/events/${eventId}/register`, { method: 'POST', token: token1 }),
    ]);
    assert.equal(dupA.status, 409);
    assert.equal(dupB.status, 409);
    const countRows = db
      .prepare('SELECT COUNT(*) AS cnt FROM registrations WHERE event_id = ? AND participant_id = ?')
      .get(eventId, user1Id);
    assert.equal(Number(countRows.cnt), 1, 'Must never create duplicate registration rows');

    console.log('Step 15-16: Cancel registration, verify all pages update, then test Register Again...');
    const cancelRes = await req(`/api/registrations/${registrationId}/cancel`, {
      method: 'POST',
      token: token1,
    });
    assert.equal(cancelRes.status, 200);

    const [mineCancelled, discoverCancelled, detailCancelled] = await Promise.all([
      req('/api/registrations/mine', { token: token1 }),
      req('/api/events/public', { token: token1 }),
      req(`/api/events/public/${eventId}`, { token: token1 }),
    ]);
    assert.equal(mineCancelled.json.registrations[0].status, 'cancelled');
    assert.equal(mineCancelled.json.registrations[0].qrToken, null);
    assert.equal(discoverCancelled.json.events.find((e) => e.id === eventId).myRegistration.status, 'cancelled');
    assert.equal(detailCancelled.json.event.myRegistration.status, 'cancelled');
    assert.equal(detailCancelled.json.event.confirmedCount, initialConfirmed);

    // Re-register after cancellation -> reactivates same row, no duplicate created
    const rereg = await req(`/api/events/${eventId}/register`, { method: 'POST', token: token1 });
    assert.equal(rereg.status, 201);
    assert.equal(rereg.json.registration.id, registrationId);
    assert.equal(rereg.json.registration.status, 'confirmed');
    const countAfterRereg = db
      .prepare('SELECT COUNT(*) AS cnt FROM registrations WHERE event_id = ? AND participant_id = ?')
      .get(eventId, user1Id);
    assert.equal(Number(countAfterRereg.cnt), 1);

    console.log('Step 17: Create Participant 2 & verify strict cross-user isolation...');
    const reg2 = await req('/api/auth/register', {
      method: 'POST',
      body: { fullName: 'Persistence Tester Two', email: email2, password, role: 'participant' },
    });
    assert.equal(reg2.status, 201);
    user2Id = reg2.json.user.id;
    const token2 = reg2.json.token;

    const mine2 = await req('/api/registrations/mine', { token: token2 });
    assert.equal(mine2.status, 200);
    assert.equal(mine2.json.registrations.length, 0, 'Participant 2 must not see Participant 1 registrations');

    const detail2 = await req(`/api/events/public/${eventId}`, { token: token2 });
    assert.equal(detail2.json.event.myRegistration, null, 'Participant 2 must see Register Now, not Participant 1 state');

    const hijackCancel = await req(`/api/registrations/${registrationId}/cancel`, {
      method: 'POST',
      token: token2,
    });
    assert.equal(hijackCancel.status, 404, 'Participant 2 must not be able to cancel Participant 1 registration');

    console.log('ALL 17 REGISTRATION PERSISTENCE, DUPLICATE & ISOLATION CHECKS PASSED!');
  } finally {
    if (user1Id) db.prepare('DELETE FROM profiles WHERE id = ?').run(user1Id);
    if (user2Id) db.prepare('DELETE FROM profiles WHERE id = ?').run(user2Id);
    db.close();
  }
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
