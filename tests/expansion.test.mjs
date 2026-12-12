import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

const BASE_URL = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const RUN_ID = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

const createdEmails = [];
const createdEventIds = [];

async function api(method, endpoint, { token, body } = {}) {
  const headers = {
    'X-Requested-With': 'JustEvent',
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${BASE_URL}${endpoint}`, {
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
  return { status: res.status, data: json };
}

async function registerUser({ fullName, email, password, role, organization }) {
  createdEmails.push(email.toLowerCase());
  const res = await api('POST', '/api/auth/register', {
    body: { fullName, email, password, role, organization },
  });
  assert.equal(res.status, 201, `Expected 201 registering ${email}, got ${res.status}: ${JSON.stringify(res.data)}`);
  return { user: res.data.user, token: res.data.token };
}

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push({ name, passed: true });
    console.log(`PASS: ${name}`);
  } catch (err) {
    results.push({ name, passed: false, error: err.message });
    console.error(`FAIL: ${name} -> ${err.message}`);
    throw err;
  }
}

function cleanupSyntheticData() {
  const dbPath = path.resolve(process.cwd(), 'data', 'justevent.db');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  try {
    for (const eventId of createdEventIds) {
      db.prepare('DELETE FROM events WHERE id = ?').run(eventId);
    }
    for (const email of createdEmails) {
      db.prepare('DELETE FROM profiles WHERE lower(email) = lower(?)').run(email);
    }
  } finally {
    db.close();
  }
}

async function main() {
  let orgA;
  let orgB;
  let part1;
  let part2;
  let mainEvent;
  let histEvent;
  let reg1;
  let reg2;

  try {
    await test('01. Public catalog check & test user creation (2 organisers, 2 participants)', async () => {
      const pub = await api('GET', '/api/events/public');
      assert.equal(pub.status, 200);
      assert.ok(Array.isArray(pub.data.events));

      orgA = await registerUser({
        fullName: 'Organiser Alpha',
        email: `org_a_${RUN_ID}@example.com`,
        password: 'Password123!',
        role: 'organiser',
        organization: 'Summit Labs',
      });
      orgB = await registerUser({
        fullName: 'Organiser Beta',
        email: `org_b_${RUN_ID}@example.com`,
        password: 'Password123!',
        role: 'organiser',
        organization: 'Other Org',
      });
      part1 = await registerUser({
        fullName: 'Participant One',
        email: `part_1_${RUN_ID}@example.com`,
        password: 'Password123!',
        role: 'participant',
      });
      part2 = await registerUser({
        fullName: 'Participant Two',
        email: `part_2_${RUN_ID}@example.com`,
        password: 'Password123!',
        role: 'participant',
      });
    });

    await test('02. Core regression: Event creation with schedule locations, capacity=1 waitlist, QR check-in & duplicate block', async () => {
      // Role isolation check: participant cannot create an event
      const forbidden = await api('POST', '/api/organiser/events', {
        token: part1.token,
        body: { title: 'Blocked' },
      });
      assert.equal(forbidden.status, 403);

      const futureDate = new Date(Date.now() + 14 * 86400_000).toISOString();
      const deadline = new Date(Date.now() + 10 * 86400_000).toISOString();

      const createRes = await api('POST', '/api/organiser/events', {
        token: orgA.token,
        body: {
          title: `Cloud Architecture Day ${RUN_ID}`,
          description: 'Full-day engineering conference with parallel architecture tracks and live labs.',
          category: 'Technology',
          venue: 'Metro Convention Center',
          eventDate: futureDate,
          registrationDeadline: deadline,
          capacity: 1,
          status: 'published',
          schedule: [
            { title: 'Opening Keynote', description: 'Main address', startTime: '09:00', endTime: '10:30', location: 'Hall A' },
            { title: 'Overlapping Track', description: 'Security lab', startTime: '10:00', endTime: '11:00', location: 'Room 204' },
            { title: 'Afternoon Panel', description: 'Cloud scaling', startTime: '13:00', endTime: '14:00', location: 'Hall B' },
          ],
        },
      });
      assert.equal(createRes.status, 201);
      mainEvent = createRes.data.event;
      createdEventIds.push(mainEvent.id);
      assert.equal(mainEvent.schedule.length, 3);
      assert.equal(mainEvent.schedule[0].location, 'Hall A');

      // Participant 1 registers -> confirmed
      const r1 = await api('POST', `/api/events/${mainEvent.id}/register`, { token: part1.token });
      assert.equal(r1.status, 201);
      reg1 = r1.data.registration;
      assert.equal(reg1.status, 'confirmed');
      assert.ok(reg1.qrToken);

      // Participant 2 registers -> waitlisted #1
      const r2 = await api('POST', `/api/events/${mainEvent.id}/register`, { token: part2.token });
      assert.equal(r2.status, 201);
      reg2 = r2.data.registration;
      assert.equal(reg2.status, 'waitlisted');
      assert.equal(reg2.waitlistPosition, 1);

      // Organiser A checks in Participant 1 via QR token
      const scan1 = await api('POST', `/api/organiser/events/${mainEvent.id}/checkin`, {
        token: orgA.token,
        body: { qrToken: reg1.qrToken },
      });
      assert.equal(scan1.status, 200);
      assert.equal(scan1.data.code, 'CHECKED_IN');

      // Duplicate check-in must be rejected
      const dupScan = await api('POST', `/api/organiser/events/${mainEvent.id}/checkin`, {
        token: orgA.token,
        body: { qrToken: reg1.qrToken },
      });
      assert.equal(dupScan.status, 409);
      assert.equal(dupScan.data.code, 'ALREADY_CHECKED_IN');
    });

    await test('03. Module 1 — No-Show Prediction (rule-based fallback, historical hybrid, RBAC isolation)', async () => {
      // Participant forbidden
      const pForbid = await api('GET', `/api/organiser/events/${mainEvent.id}/noshow-prediction`, {
        token: part1.token,
      });
      assert.equal(pForbid.status, 403);

      // Other organiser blocked
      const bForbid = await api('GET', `/api/organiser/events/${mainEvent.id}/noshow-prediction`, {
        token: orgB.token,
      });
      assert.equal(bForbid.status, 404);

      // Rule-based prediction when organiser has no prior completed events
      const pred1 = await api('GET', `/api/organiser/events/${mainEvent.id}/noshow-prediction`, {
        token: orgA.token,
      });
      assert.equal(pred1.status, 200);
      assert.equal(pred1.data.prediction.dataMode, 'rule_based');
      assert.ok(pred1.data.prediction.factors.length >= 3);
      assert.ok(pred1.data.prediction.disclaimer.toLowerCase().includes('not a guarantee'));

      // Create & complete a historical event to exercise historical_hybrid mode
      const pastDate = new Date(Date.now() + 7 * 86400_000).toISOString();
      const pastDeadline = new Date(Date.now() + 5 * 86400_000).toISOString();
      const hCreate = await api('POST', '/api/organiser/events', {
        token: orgA.token,
        body: {
          title: `Historical Event ${RUN_ID}`,
          description: 'Prior completed summit used for attendance history validation.',
          category: 'Technology',
          venue: 'Downtown Hall',
          eventDate: pastDate,
          registrationDeadline: pastDeadline,
          capacity: 10,
          status: 'published',
        },
      });
      assert.equal(hCreate.status, 201);
      histEvent = hCreate.data.event;
      createdEventIds.push(histEvent.id);

      const hReg = await api('POST', `/api/events/${histEvent.id}/register`, { token: part2.token });
      assert.equal(hReg.status, 201);
      await api('POST', `/api/organiser/events/${histEvent.id}/checkin`, {
        token: orgA.token,
        body: { qrToken: hReg.data.registration.qrToken },
      });
      await api('PATCH', `/api/organiser/events/${histEvent.id}/status`, {
        token: orgA.token,
        body: { status: 'completed' },
      });

      const pred2 = await api('GET', `/api/organiser/events/${mainEvent.id}/noshow-prediction`, {
        token: orgA.token,
      });
      assert.equal(pred2.status, 200);
      assert.equal(pred2.data.prediction.dataMode, 'historical_hybrid');
      assert.ok(pred2.data.prediction.historicalEventsUsed >= 1);
    });

    await test('04. Module 2 — Attendee Networking (opt-in, privacy, interest search, connect, block, report)', async () => {
      // Opt in both participants
      const p1Prof = await api('PUT', '/api/networking/profile', {
        token: part1.token,
        body: {
          optedIn: true,
          visibility: 'all_participants',
          headline: 'Distributed Systems Engineer',
          roleTitle: 'Staff Engineer',
          company: 'CloudCore',
          bio: 'Interested in resilient infrastructure.',
          interests: ['AI', 'Security', 'Cloud'],
        },
      });
      assert.equal(p1Prof.status, 200);

      const p2Prof = await api('PUT', '/api/networking/profile', {
        token: part2.token,
        body: {
          optedIn: true,
          visibility: 'all_participants',
          headline: 'Security Architect',
          roleTitle: 'Principal Architect',
          company: 'ShieldOps',
          bio: 'Building zero-trust platforms.',
          interests: ['Security', 'DevOps'],
        },
      });
      assert.equal(p2Prof.status, 200);

      // Interest-based discovery must find Participant 2 and NEVER expose email
      const disc = await api('GET', '/api/networking/discover?interest=Security', { token: part1.token });
      assert.equal(disc.status, 200);
      const foundP2 = disc.data.peers.find((p) => p.userId === part2.user.id);
      assert.ok(foundP2, 'Participant 2 should appear in Security interest discovery');
      assert.equal(foundP2.email, undefined, 'Private email must NEVER be exposed in networking directory');

      // Connection request + accept
      const connReq = await api('POST', '/api/networking/connect', {
        token: part1.token,
        body: { recipientId: part2.user.id, message: 'Great to meet at the summit!' },
      });
      assert.equal(connReq.status, 201);

      const acceptRes = await api('PATCH', `/api/networking/connections/${connReq.data.id}`, {
        token: part2.token,
        body: { status: 'accepted' },
      });
      assert.equal(acceptRes.status, 200);
      assert.equal(acceptRes.data.status, 'accepted');

      // Safety report
      const repRes = await api('POST', '/api/networking/report', {
        token: part1.token,
        body: { userId: part2.user.id, reason: 'spam', details: 'Automated test safety report.' },
      });
      assert.equal(repRes.status, 201);

      // Blocking hides user bidirectionally
      const blkRes = await api('POST', '/api/networking/block', {
        token: part1.token,
        body: { userId: part2.user.id },
      });
      assert.equal(blkRes.status, 201);

      const discAfterBlock = await api('GET', '/api/networking/discover?interest=Security', { token: part1.token });
      assert.equal(
        discAfterBlock.data.peers.some((p) => p.userId === part2.user.id),
        false,
        'Blocked user must not appear in discovery',
      );
      const discReverse = await api('GET', '/api/networking/discover?interest=Security', { token: part2.token });
      assert.equal(
        discReverse.data.peers.some((p) => p.userId === part1.user.id),
        false,
        'Blocker must be hidden from blocked user too',
      );
    });

    await test('05. Module 3 — Post-Event Feedback & Organiser Impact Reports', async () => {
      // Waitlisted participant 2 cannot submit feedback for mainEvent
      const fbBlocked = await api('POST', `/api/events/${mainEvent.id}/feedback`, {
        token: part2.token,
        body: { rating: 5, contentRating: 5, organisationRating: 5, comment: 'Test', wouldRecommend: true },
      });
      assert.equal(fbBlocked.status, 403);

      // Checked-in participant 1 submits feedback
      const fbOk = await api('POST', `/api/events/${mainEvent.id}/feedback`, {
        token: part1.token,
        body: {
          rating: 5,
          contentRating: 4,
          organisationRating: 5,
          comment: 'Well-organised keynote and smooth QR check-in.',
          wouldRecommend: true,
        },
      });
      assert.equal(fbOk.status, 201);

      // Participant cannot access organiser impact report
      const impForbid = await api('GET', `/api/organiser/events/${mainEvent.id}/impact-report`, {
        token: part1.token,
      });
      assert.equal(impForbid.status, 403);

      // Organiser A retrieves Impact Report
      const impRes = await api('GET', `/api/organiser/events/${mainEvent.id}/impact-report`, {
        token: orgA.token,
      });
      assert.equal(impRes.status, 200);
      assert.equal(impRes.data.report.attendance.checkedIn, 1);
      assert.equal(impRes.data.report.engagement.feedbackResponses, 1);
      assert.equal(impRes.data.report.satisfaction.averageRating, 5);
      assert.equal(impRes.data.report.satisfaction.recommendationRate, 100);
    });

    await test('06. Module 4 — Personalised Event Schedule (bookmarks, overlap conflict 409, override, reminders)', async () => {
      const s1 = mainEvent.schedule[0]; // 09:00-10:30
      const s2 = mainEvent.schedule[1]; // 10:00-11:00 (overlaps s1)
      const s3 = mainEvent.schedule[2]; // 13:00-14:00 (no overlap)

      const b1 = await api('POST', '/api/participant/agenda/bookmarks', {
        token: part1.token,
        body: { scheduleId: s1.id, reminderMinutes: 15, allowOverlap: false },
      });
      assert.equal(b1.status, 201);

      // Overlapping session must trigger 409 conflict unless allowOverlap=true
      const b2Conflict = await api('POST', '/api/participant/agenda/bookmarks', {
        token: part1.token,
        body: { scheduleId: s2.id, reminderMinutes: 15, allowOverlap: false },
      });
      assert.equal(b2Conflict.status, 409);
      assert.equal(b2Conflict.data.code, 'OVERLAP_CONFLICT');

      // Override overlap explicitly
      const b2Override = await api('POST', '/api/participant/agenda/bookmarks', {
        token: part1.token,
        body: { scheduleId: s2.id, reminderMinutes: 30, allowOverlap: true },
      });
      assert.equal(b2Override.status, 201);

      // Non-overlapping session
      const b3 = await api('POST', '/api/participant/agenda/bookmarks', {
        token: part1.token,
        body: { scheduleId: s3.id, reminderMinutes: 10, allowOverlap: false },
      });
      assert.equal(b3.status, 201);

      // Personal agenda flags s1 & s2 as conflicting and s3 as clear
      const agendaRes = await api('GET', '/api/participant/agenda', { token: part1.token });
      assert.equal(agendaRes.status, 200);
      const item1 = agendaRes.data.agenda.find((a) => a.scheduleId === s1.id);
      const item3 = agendaRes.data.agenda.find((a) => a.scheduleId === s3.id);
      assert.equal(item1.hasConflict, true);
      assert.equal(item1.location, 'Hall A');
      assert.equal(item3.hasConflict, false);

      // Update reminder & delete bookmark
      const updRem = await api('PATCH', `/api/participant/agenda/bookmarks/${s3.id}`, {
        token: part1.token,
        body: { reminderMinutes: 60 },
      });
      assert.equal(updRem.status, 200);

      const delB = await api('DELETE', `/api/participant/agenda/bookmarks/${s2.id}`, {
        token: part1.token,
      });
      assert.equal(delB.status, 200);
    });

    await test('07. Module 5 — Lost & Found (submission, private contact protection, organiser moderation)', async () => {
      const submitRes = await api('POST', '/api/lost-found', {
        token: part1.token,
        body: {
          eventId: mainEvent.id,
          reportType: 'lost',
          itemName: 'Silver USB-C Hub',
          description: 'Lost near the front row after the opening keynote.',
          locationHint: 'Hall A, Row 2',
          contactNote: 'Private phone: +1-555-0199',
        },
      });
      assert.equal(submitRes.status, 201);
      const itemId = submitRes.data.id;

      // Participant 2 cannot see pending report or private contactNote
      const p2List1 = await api('GET', `/api/lost-found?eventId=${mainEvent.id}`, { token: part2.token });
      assert.equal(p2List1.status, 200);
      assert.equal(p2List1.data.items.some((i) => i.id === itemId), false);

      // Participant cannot moderate reports
      const modForbid = await api('PATCH', `/api/organiser/lost-found/${itemId}`, {
        token: part2.token,
        body: { status: 'approved' },
      });
      assert.equal(modForbid.status, 403);

      // Organiser A sees private contactNote
      const orgQueue = await api('GET', `/api/organiser/lost-found?eventId=${mainEvent.id}`, { token: orgA.token });
      assert.equal(orgQueue.status, 200);
      const queuedItem = orgQueue.data.items.find((i) => i.id === itemId);
      assert.ok(queuedItem);
      assert.equal(queuedItem.contactNote, 'Private phone: +1-555-0199');

      // Organiser A approves and later marks returned
      const approveRes = await api('PATCH', `/api/organiser/lost-found/${itemId}`, {
        token: orgA.token,
        body: { status: 'approved', moderationNote: 'Checked with Hall A staff.' },
      });
      assert.equal(approveRes.status, 200);

      // Participant 2 now sees approved item, STILL with zero contactNote
      const p2List2 = await api('GET', `/api/lost-found?eventId=${mainEvent.id}`, { token: part2.token });
      const pubItem = p2List2.data.items.find((i) => i.id === itemId);
      assert.ok(pubItem, 'Approved item should be visible to other participants');
      assert.equal(pubItem.contactNote, undefined, 'Private contactNote must NEVER leak to other participants');

      const retRes = await api('PATCH', `/api/organiser/lost-found/${itemId}`, {
        token: orgA.token,
        body: { status: 'returned', moderationNote: 'Returned at Registration Desk.' },
      });
      assert.equal(retRes.status, 200);
      assert.equal(retRes.data.status, 'returned');
    });

    await test('08. Module 6 — Event Budget Tracker (planned budget, expenses, balance math, strict organiser RBAC)', async () => {
      // Participant blocked
      const pBlock = await api('GET', `/api/organiser/events/${mainEvent.id}/budget`, { token: part1.token });
      assert.equal(pBlock.status, 403);

      // Other organiser blocked
      const bBlock = await api('GET', `/api/organiser/events/${mainEvent.id}/budget`, { token: orgB.token });
      assert.equal(bBlock.status, 404);

      // Organiser A sets planned budget
      const setB = await api('PUT', `/api/organiser/events/${mainEvent.id}/budget`, {
        token: orgA.token,
        body: { plannedBudget: 5000, currency: 'USD', notes: 'Q4 conference budget' },
      });
      assert.equal(setB.status, 200);

      const exp1 = await api('POST', `/api/organiser/events/${mainEvent.id}/expenses`, {
        token: orgA.token,
        body: { category: 'Venue', description: 'Main hall deposit', amount: 2200, expenseDate: '2026-12-01', vendor: 'Metro Venue' },
      });
      assert.equal(exp1.status, 201);

      const exp2 = await api('POST', `/api/organiser/events/${mainEvent.id}/expenses`, {
        token: orgA.token,
        body: { category: 'Catering', description: 'Coffee & lunch service', amount: 800, expenseDate: '2026-12-05', vendor: 'FreshBite' },
      });
      assert.equal(exp2.status, 201);

      const summary1 = await api('GET', `/api/organiser/events/${mainEvent.id}/budget`, { token: orgA.token });
      assert.equal(summary1.status, 200);
      assert.equal(summary1.data.budget.plannedBudget, 5000);
      assert.equal(summary1.data.budget.actualExpenses, 3000);
      assert.equal(summary1.data.budget.remainingBalance, 2000);
      assert.equal(summary1.data.budget.utilizationPercent, 60);
      assert.equal(summary1.data.budget.categoryBreakdown.length, 2);

      // Delete expense 2 and verify recalculation
      const delExp = await api('DELETE', `/api/organiser/events/${mainEvent.id}/expenses/${exp2.data.id}`, {
        token: orgA.token,
      });
      assert.equal(delExp.status, 200);

      const summary2 = await api('GET', `/api/organiser/events/${mainEvent.id}/budget`, { token: orgA.token });
      assert.equal(summary2.data.budget.actualExpenses, 2200);
      assert.equal(summary2.data.budget.remainingBalance, 2800);
    });

    await test('09. Module 7 — Digital Certificates (authorised issue, custom template, public verify, revoke)', async () => {
      // Participant cannot issue certificates
      const pIssue = await api('POST', `/api/organiser/events/${mainEvent.id}/certificates/issue`, {
        token: part1.token,
        body: { registrationId: reg1.id, template: 'modern' },
      });
      assert.equal(pIssue.status, 403);

      // Organiser A cannot issue certificate to non-checked-in registration
      const ineligible = await api('POST', `/api/organiser/events/${mainEvent.id}/certificates/issue`, {
        token: orgA.token,
        body: { registrationId: reg2.id, template: 'modern' },
      });
      assert.equal(ineligible.status, 400);

      // Organiser A issues/updates certificate with 'modern' template for checked-in Participant 1
      const issued = await api('POST', `/api/organiser/events/${mainEvent.id}/certificates/issue`, {
        token: orgA.token,
        body: { registrationId: reg1.id, template: 'modern' },
      });
      assert.equal(issued.status, 201);
      const certCode = issued.data.certificateCode;
      assert.ok(certCode.startsWith('JE-CERT-'));

      // Public verification (no auth required) confirms active status and exposes NO email
      const pubVerify = await api('GET', `/api/certificates/verify/${certCode}`);
      assert.equal(pubVerify.status, 200);
      assert.equal(pubVerify.data.valid, true);
      assert.equal(pubVerify.data.status, 'active');
      assert.equal(pubVerify.data.certificate.template, 'modern');
      assert.equal(pubVerify.data.certificate.participantEmail, undefined);

      // Retrieve cert ID from organiser roster & revoke it
      const roster = await api('GET', `/api/organiser/events/${mainEvent.id}/certificates`, { token: orgA.token });
      assert.equal(roster.status, 200);
      const rec = roster.data.records.find((r) => r.registrationId === reg1.id);
      assert.ok(rec?.certificate?.id);

      const revoke = await api('PATCH', `/api/organiser/certificates/${rec.certificate.id}/revoke`, {
        token: orgA.token,
        body: { reason: 'Duplicate issuance audit test' },
      });
      assert.equal(revoke.status, 200);

      // Public verification now shows revoked
      const verifyAfterRevoke = await api('GET', `/api/certificates/verify/${certCode}`);
      assert.equal(verifyAfterRevoke.status, 200);
      assert.equal(verifyAfterRevoke.data.valid, false);
      assert.equal(verifyAfterRevoke.data.status, 'revoked');

      // Participant active certificate list excludes revoked certificate
      const pCerts = await api('GET', '/api/participant/certificates', { token: part1.token });
      assert.equal(
        pCerts.data.certificates.some((c) => c.certificateCode === certCode),
        false,
        'Revoked certificate must not appear in participant active downloads',
      );
    });

    console.log(`\nALL ${results.length}/${results.length} END-TO-END & SECURITY TESTS PASSED.`);
  } finally {
    cleanupSyntheticData();
    console.log('Cleanup complete: synthetic test records removed.');
  }
}

main().catch((err) => {
  console.error('\nTEST SUITE FAILED:', err);
  process.exit(1);
});
