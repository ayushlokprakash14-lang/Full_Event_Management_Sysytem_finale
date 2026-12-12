import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), 'justevent-data')
  : path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'justevent.db');

export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('participant', 'organiser')),
    organization TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    organiser_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    image_url TEXT,
    venue TEXT NOT NULL,
    event_date TEXT NOT NULL,
    registration_deadline TEXT NOT NULL,
    capacity INTEGER NOT NULL CHECK (capacity > 0),
    category TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'completed', 'cancelled')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS event_schedule (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS registrations (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    participant_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    registration_code TEXT NOT NULL UNIQUE,
    qr_token TEXT UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('confirmed', 'waitlisted', 'cancelled')),
    waitlist_position INTEGER,
    checked_in INTEGER NOT NULL DEFAULT 0,
    checked_in_at TEXT,
    registered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (event_id, participant_id)
  );

  CREATE TABLE IF NOT EXISTS announcements (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    organiser_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    priority TEXT NOT NULL DEFAULT 'info' CHECK (priority IN ('info', 'update', 'urgent')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    event_id TEXT REFERENCES events(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS certificates (
    id TEXT PRIMARY KEY,
    registration_id TEXT NOT NULL UNIQUE REFERENCES registrations(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    participant_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    certificate_code TEXT NOT NULL UNIQUE,
    issued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE INDEX IF NOT EXISTS idx_events_status_date ON events (status, event_date);
  CREATE INDEX IF NOT EXISTS idx_events_organiser ON events (organiser_id);
  CREATE INDEX IF NOT EXISTS idx_registrations_event_status ON registrations (event_id, status);
  CREATE INDEX IF NOT EXISTS idx_registrations_participant ON registrations (participant_id);
  CREATE INDEX IF NOT EXISTS idx_registrations_qr ON registrations (qr_token);
  CREATE INDEX IF NOT EXISTS idx_schedule_event ON event_schedule (event_id, sort_order);
  CREATE INDEX IF NOT EXISTS idx_announcements_event ON announcements (event_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, is_read, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

  -- Expansion Tables (Networking, Feedback, Personalised Schedule, Lost & Found, Budget)
  CREATE TABLE IF NOT EXISTS networking_profiles (
    user_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
    opted_in INTEGER NOT NULL DEFAULT 0,
    visibility TEXT NOT NULL DEFAULT 'event_attendees' CHECK (visibility IN ('event_attendees', 'all_participants', 'hidden')),
    headline TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    interests TEXT NOT NULL DEFAULT '[]',
    company TEXT NOT NULL DEFAULT '',
    role_title TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS networking_blocks (
    id TEXT PRIMARY KEY,
    blocker_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (blocker_id, blocked_id),
    CHECK (blocker_id <> blocked_id)
  );

  CREATE TABLE IF NOT EXISTS networking_reports (
    id TEXT PRIMARY KEY,
    reporter_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    reported_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'dismissed')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    CHECK (reporter_id <> reported_id)
  );

  CREATE TABLE IF NOT EXISTS networking_connections (
    id TEXT PRIMARY KEY,
    requester_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    recipient_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
    message TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (requester_id, recipient_id),
    CHECK (requester_id <> recipient_id)
  );

  CREATE TABLE IF NOT EXISTS event_feedback (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    participant_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    content_rating INTEGER NOT NULL CHECK (content_rating BETWEEN 1 AND 5),
    organisation_rating INTEGER NOT NULL CHECK (organisation_rating BETWEEN 1 AND 5),
    comment TEXT NOT NULL DEFAULT '',
    would_recommend INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (event_id, participant_id)
  );

  CREATE TABLE IF NOT EXISTS schedule_bookmarks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    schedule_id TEXT NOT NULL REFERENCES event_schedule(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    reminder_minutes INTEGER NOT NULL DEFAULT 15 CHECK (reminder_minutes IN (0, 5, 15, 30, 60)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (user_id, schedule_id)
  );

  CREATE TABLE IF NOT EXISTS lost_found_items (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    reporter_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    report_type TEXT NOT NULL CHECK (report_type IN ('lost', 'found')),
    item_name TEXT NOT NULL,
    description TEXT NOT NULL,
    location_hint TEXT NOT NULL DEFAULT '',
    photo_url TEXT,
    contact_note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'matched', 'returned', 'rejected')),
    moderation_note TEXT NOT NULL DEFAULT '',
    moderated_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS event_budgets (
    event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
    planned_budget REAL NOT NULL DEFAULT 0 CHECK (planned_budget >= 0),
    currency TEXT NOT NULL DEFAULT 'USD',
    notes TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS event_expenses (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    amount REAL NOT NULL CHECK (amount > 0),
    expense_date TEXT NOT NULL,
    vendor TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  );

  CREATE INDEX IF NOT EXISTS idx_net_profiles_optin ON networking_profiles (opted_in, visibility);
  CREATE INDEX IF NOT EXISTS idx_net_blocks_pair ON networking_blocks (blocker_id, blocked_id);
  CREATE INDEX IF NOT EXISTS idx_net_conn_users ON networking_connections (requester_id, recipient_id);
  CREATE INDEX IF NOT EXISTS idx_feedback_event ON event_feedback (event_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON schedule_bookmarks (user_id, event_id);
  CREATE INDEX IF NOT EXISTS idx_lost_found_event ON lost_found_items (event_id, status, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_expenses_event ON event_expenses (event_id, expense_date DESC);
`);

function ensureColumn(table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('event_schedule', 'location', `TEXT NOT NULL DEFAULT 'Main Hall'`);
ensureColumn('certificates', 'template', `TEXT NOT NULL DEFAULT 'classic'`);
ensureColumn('certificates', 'status', `TEXT NOT NULL DEFAULT 'active'`);
ensureColumn('certificates', 'issued_by', `TEXT REFERENCES profiles(id) ON DELETE SET NULL`);
ensureColumn('certificates', 'revoked_at', `TEXT`);
ensureColumn('certificates', 'revoked_reason', `TEXT`);

// Demo metadata & rich event/profile columns (non-destructive)
ensureColumn('profiles', 'is_demo', `INTEGER NOT NULL DEFAULT 0`);
ensureColumn('profiles', 'bio', `TEXT NOT NULL DEFAULT ''`);
ensureColumn('profiles', 'interests', `TEXT NOT NULL DEFAULT '[]'`);
ensureColumn('profiles', 'avatar_url', `TEXT`);
ensureColumn('profiles', 'email_confirmed', `INTEGER NOT NULL DEFAULT 1`);
ensureColumn('profiles', 'email_confirm_token_hash', `TEXT`);
ensureColumn('profiles', 'password_reset_token_hash', `TEXT`);
ensureColumn('profiles', 'password_reset_expires_at', `TEXT`);

ensureColumn('events', 'end_date', `TEXT`);
ensureColumn('events', 'event_mode', `TEXT NOT NULL DEFAULT 'offline'`);
ensureColumn('events', 'entry_fee', `REAL NOT NULL DEFAULT 0`);
ensureColumn('events', 'currency', `TEXT NOT NULL DEFAULT 'INR'`);
ensureColumn('events', 'tags', `TEXT NOT NULL DEFAULT '[]'`);
ensureColumn('events', 'is_demo', `INTEGER NOT NULL DEFAULT 0`);


export function runTransaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error if transaction already aborted
    }
    throw err;
  }
}

export function generateId(): string {
  return crypto.randomUUID();
}

export function generateRegistrationCode(): string {
  return `JE-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function generateQrToken(): string {
  return `JE-QR-${crypto.randomBytes(16).toString('hex')}`;
}

export function generateCertificateCode(): string {
  return `JE-CERT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function seedShowcaseEventsIfEmpty(): void {
  const existingEvents = db.prepare('SELECT COUNT(*) as count FROM events').get() as { count: number };
  if (existingEvents.count > 0) return;

  runTransaction(() => {
    const showcaseOrgId = 'org-showcase-justevent';
    const showcaseAtt1 = 'att-showcase-1';
    const showcaseAtt2 = 'att-showcase-2';

    const insertProfile = db.prepare(`
      INSERT OR IGNORE INTO profiles (id, email, password_hash, full_name, role, organization)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    // Showcase profiles are locked (!locked) so they cannot be logged into directly;
    // users register their own real Participant and Organiser accounts.
    insertProfile.run(
      showcaseOrgId,
      'curators@justevent.showcase',
      '!locked',
      'Elena Vance',
      'organiser',
      'Meridian Summit Collective',
    );
    insertProfile.run(
      showcaseAtt1,
      'maya.lin@justevent.showcase',
      '!locked',
      'Maya Lin',
      'participant',
      null,
    );
    insertProfile.run(
      showcaseAtt2,
      'david.okafor@justevent.showcase',
      '!locked',
      'David Okafor',
      'participant',
      null,
    );

    const now = Date.now();
    const daysFromNow = (days: number, hour = 9) => {
      const d = new Date(now + days * 24 * 60 * 60 * 1000);
      d.setUTCHours(hour, 0, 0, 0);
      return d.toISOString();
    };

    const insertEvent = db.prepare(`
      INSERT INTO events (id, organiser_id, title, description, image_url, venue, event_date, registration_deadline, capacity, category, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertSchedule = db.prepare(`
      INSERT INTO event_schedule (id, event_id, title, description, start_time, end_time, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const insertAnnouncement = db.prepare(`
      INSERT INTO announcements (id, event_id, organiser_id, title, message, priority)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    const insertReg = db.prepare(`
      INSERT INTO registrations (id, event_id, participant_id, registration_code, qr_token, status, waitlist_position, checked_in, checked_in_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const ev1 = 'evt-systems-summit-2027';
    insertEvent.run(
      ev1,
      showcaseOrgId,
      'Distributed Systems Architecture Summit',
      'A full-day technical summit for backend architects, platform engineers, and infrastructure leads covering consensus protocols, zero-downtime migrations, and real-time event pipelines.',
      '/src/assets/images/event_tech_summit_1797058810350.jpg',
      'Civic Auditorium, Hall A — San Francisco',
      daysFromNow(18, 9),
      daysFromNow(15, 23),
      180,
      'Technology',
      'published',
    );
    insertSchedule.run(generateId(), ev1, 'Badge Pickup & QR Check-In', 'Present your JustEvent digital QR pass at the main concourse turnstiles.', '08:30', '09:15', 0);
    insertSchedule.run(generateId(), ev1, 'Opening Keynote: Resilient Event Pipelines', 'Designing deterministic state transitions under burst concurrency.', '09:30', '10:45', 1);
    insertSchedule.run(generateId(), ev1, 'Deep Dive: Transactional Queues & Locking', 'Live benchmarks comparing pessimistic row locks and optimistic retries.', '11:15', '12:30', 2);
    insertSchedule.run(generateId(), ev1, 'Architecture Roundtable & Closing Mixer', 'Small-group reviews with principal engineers across cloud infrastructure teams.', '15:00', '17:00', 3);
    insertAnnouncement.run(generateId(), ev1, showcaseOrgId, 'Express QR Lanes Open at 08:15', 'Download your QR pass ahead of arrival for 3-second entry through the North Concourse scanners.', 'info');
    insertReg.run(generateId(), ev1, showcaseAtt1, 'JE-SYS101', generateQrToken(), 'confirmed', null, 0, null);
    insertReg.run(generateId(), ev1, showcaseAtt2, 'JE-SYS102', generateQrToken(), 'confirmed', null, 0, null);

    const ev2 = 'evt-product-design-atelier';
    insertEvent.run(
      ev2,
      showcaseOrgId,
      'Design Systems & Spatial UI Workshop',
      'Hands-on studio intensive focused on typographic math, accessible dark-surface contrast calibration, and high-density operational dashboards.',
      '/src/assets/images/event_design_workshop_1797058812236.jpg',
      'Foundry Loft 4B — Brooklyn',
      daysFromNow(11, 13),
      daysFromNow(9, 23),
      2,
      'Design',
      'published',
    );
    insertSchedule.run(generateId(), ev2, 'Studio Check-In & Espresso Bar', 'Scan your QR entry pass at Loft 4B reception.', '13:00', '13:30', 0);
    insertSchedule.run(generateId(), ev2, 'Part 1: Contrast Math & Token Hierarchies', 'Structuring neutral surfaces and tabular figures for complex data views.', '13:30', '15:30', 1);
    insertSchedule.run(generateId(), ev2, 'Part 2: Live Critique & Component Audit', 'Collaborative teardown of real production interfaces.', '15:45', '17:30', 2);
    insertAnnouncement.run(generateId(), ev2, showcaseOrgId, 'Waitlist Active — Automatic Seat Promotion Enabled', 'All studio benches are currently reserved. Join the waitlist to receive instant automatic promotion if a seat opens.', 'update');
    // Fill both seats so participants can immediately experience the Smart Waitlist!
    insertReg.run(generateId(), ev2, showcaseAtt1, 'JE-DSN201', generateQrToken(), 'confirmed', null, 0, null);
    insertReg.run(generateId(), ev2, showcaseAtt2, 'JE-DSN202', generateQrToken(), 'confirmed', null, 0, null);

    const ev3 = 'evt-builders-hackathon';
    insertEvent.run(
      ev3,
      showcaseOrgId,
      'Midnight Full-Stack Builders Hackathon',
      '24-hour engineering sprint bringing together full-stack developers, security researchers, and product builders to ship production software from scratch.',
      '/src/assets/images/event_ai_hackathon_1797058811863.jpg',
      'Glass Pavilion Commons — Austin',
      daysFromNow(25, 18),
      daysFromNow(22, 23),
      120,
      'Workshop',
      'published',
    );
    insertSchedule.run(generateId(), ev3, 'Team Formation & Kickoff', 'Briefing on judging criteria, security standards, and demo slots.', '18:00', '19:30', 0);
    insertSchedule.run(generateId(), ev3, 'Build Sprint & Mentor Office Hours', 'Continuous architectural reviews with staff engineers.', '19:30', '12:00', 1);
    insertSchedule.run(generateId(), ev3, 'Live Stage Demos & Awards', 'Three-minute live product demonstrations followed by jury deliberation.', '14:00', '17:30', 2);
    insertReg.run(generateId(), ev3, showcaseAtt1, 'JE-HCK301', generateQrToken(), 'confirmed', null, 0, null);

    const ev4 = 'evt-founders-forum';
    insertEvent.run(
      ev4,
      showcaseOrgId,
      'Technical Founders & Operators Forum',
      'Candid fireside conversations with engineering-led founders on scaling B2B infrastructure, navigating enterprise security reviews, and maintaining execution velocity.',
      '/src/assets/images/event_founder_forum_1797058812441.jpg',
      'Walnut Acoustic Hall — Seattle',
      daysFromNow(32, 17),
      daysFromNow(29, 23),
      75,
      'Business',
      'published',
    );
    insertSchedule.run(generateId(), ev4, 'Doors Open & QR Verification', 'Evening reception and private hall entry.', '17:00', '17:45', 0);
    insertSchedule.run(generateId(), ev4, 'Fireside Panel: From Prototype to Production', 'Operational lessons from scaling mission-critical SaaS platforms.', '17:45', '19:15', 1);
    insertSchedule.run(generateId(), ev4, 'Curated Operator Dinner', 'Seated conversations grouped by stage and engineering focus.', '19:30', '21:30', 2);
  });
}

seedShowcaseEventsIfEmpty();
