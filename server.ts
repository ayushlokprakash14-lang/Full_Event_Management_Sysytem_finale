import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  clearSessionCookie,
  createSession,
  getServerSupabaseConfig,
  getServerSupabaseDiagnostics,
  hashPassword,
  optionalAuth,
  requireAuth,
  requireRole,
  revokeSession,
  setSessionCookie,
  verifyPassword,
  type AuthenticatedRequest,
} from './src/server/auth.ts';
import {
  db,
  generateCertificateCode,
  generateId,
  generateQrToken,
  generateRegistrationCode,
  runTransaction,
} from './src/server/db.ts';
import { seedComprehensiveDemoData } from './src/server/seedDemoData.ts';
import {
  notifyOrganiserUpdate,
  registerOrganiserStream,
  unregisterOrganiserStream,
} from './src/server/realtime.ts';
import { registerExpansionRoutes } from './src/server/expansionRoutes.ts';
import {
  cancelRegistrationInSupabase,
  checkinRegistrationInSupabase,
  fetchEventRegistrationCountsFromSupabase,
  fetchEventRegistrationsForOrganiserFromSupabase,
  fetchMyRegistrationsFromSupabase,
  registerForEventInSupabase,
  SupabaseRegistrationError,
} from './src/server/supabaseRegistrations.ts';
import {
  checkSupabaseConnectivity,
  createAnnouncementInSupabase,
  createEventInSupabase,
  deleteDraftEventInSupabase,
  fetchAllOrganiserRegistrationsFromSupabase,
  fetchNotificationsFromSupabase,
  fetchOrganiserAnnouncementsFromSupabase,
  fetchOrganiserEventsFromSupabase,
  fetchParticipantAnnouncementsFromSupabase,
  fetchParticipantCertificatesFromSupabase,
  fetchPublishedEventsFromSupabase,
  fetchSingleEventFromSupabase,
  isUuid,
  markNotificationsReadInSupabase,
  updateEventInSupabase,
  updateEventStatusInSupabase,
} from './src/server/supabaseStore.ts';
import type {
  AnnouncementPriority,
  CheckInResult,
  EventItem,
  EventMode,
  EventStatus,
  HealthScoreBreakdown,
  RegistrationItem,
  RegistrationStatus,
  ScheduleItem,
  UserRole,
} from './src/types.ts';

// Populate realistic demo events, profiles, schedules, budgets, feedback, lost & found, and certificates idempotently
seedComprehensiveDemoData();

const app = express();
app.set('trust proxy', 1);

// Prevent browsers and edge CDNs from caching authenticated/dynamic API responses
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// ============================================================================
// Same-Origin Supabase Reverse Proxy (bypasses ISP/DNS blocks on *.supabase.co)
// Strictly proxies only /auth/v1/* and /rest/v1/* to the configured server env URL.
// ============================================================================
app.all('/api/supabase/*', express.raw({ type: '*/*', limit: '2mb' }), async (req, res) => {
  const sbConfig = getServerSupabaseConfig();
  if (!sbConfig) {
    res.status(501).json({
      error: getServerSupabaseDiagnostics().configError || 'Supabase server proxy is not configured.',
      code: 'PROXY_NOT_CONFIGURED',
      diagnostics: getServerSupabaseDiagnostics(),
    });
    return;
  }

  const rawSubpath = req.path.replace(/^\/api\/supabase\/?/, '');
  const isAllowedPrefix = rawSubpath.startsWith('auth/v1/') || rawSubpath.startsWith('rest/v1/');
  if (
    !isAllowedPrefix ||
    rawSubpath.includes('..') ||
    rawSubpath.includes('\\') ||
    rawSubpath.includes('@') ||
    rawSubpath.includes('//')
  ) {
    res.status(403).json({ error: 'Disallowed Supabase proxy path.', code: 'FORBIDDEN_PROXY_PATH' });
    return;
  }

  const queryIndex = req.originalUrl.indexOf('?');
  const queryString = queryIndex !== -1 ? req.originalUrl.slice(queryIndex) : '';
  const targetUrl = new URL(`/${rawSubpath}${queryString}`, sbConfig.url);
  if (targetUrl.origin !== sbConfig.url) {
    res.status(403).json({ error: 'Invalid proxy target origin.', code: 'FORBIDDEN_PROXY_PATH' });
    return;
  }

  const forwardHeaders = new Headers();
  const allowedIncomingHeaders = [
    'accept',
    'accept-profile',
    'authorization',
    'content-profile',
    'content-type',
    'prefer',
    'range',
    'x-client-info',
    'x-supabase-api-version',
  ];
  const incomingClientApikey =
    typeof req.headers.apikey === 'string' ? req.headers.apikey.trim() : '';

  for (const name of allowedIncomingHeaders) {
    const val = req.headers[name];
    if (typeof val === 'string' && val) {
      forwardHeaders.set(name, val);
    } else if (Array.isArray(val) && val.length > 0) {
      forwardHeaders.set(name, val.join(', '));
    }
  }

  // Always pair targetUrl (sbConfig.url) with its authoritative server anon/publishable key
  // so stale frontend bundles never send mismatched apikey headers.
  forwardHeaders.set('apikey', sbConfig.anonKey);

  // If the client passed its own anon/publishable key in Authorization (unauthenticated SDK call),
  // keep it synchronized with sbConfig.anonKey while preserving real user session JWTs untouched.
  const incomingAuth = forwardHeaders.get('authorization');
  if (incomingAuth && incomingClientApikey && incomingAuth === `Bearer ${incomingClientApikey}`) {
    forwardHeaders.set('authorization', `Bearer ${sbConfig.anonKey}`);
  }

  const method = req.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  let bodyPayload: Uint8Array<ArrayBuffer> | string | undefined;
  if (hasBody && req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) {
      if (req.body.length > 0) {
        const bytes = new Uint8Array(new ArrayBuffer(req.body.length));
        bytes.set(req.body);
        bodyPayload = bytes;
      }
    } else if (typeof req.body === 'string') {
      if (req.body.length > 0) bodyPayload = req.body;
    } else if (typeof req.body === 'object' && Object.keys(req.body as Record<string, unknown>).length > 0) {
      bodyPayload = JSON.stringify(req.body);
      if (!forwardHeaders.has('content-type')) {
        forwardHeaders.set('content-type', 'application/json');
      }
    }
  }

  const doUpstreamFetch = async (): Promise<globalThis.Response> =>
    fetch(targetUrl.toString(), {
      method,
      headers: forwardHeaders,
      body: bodyPayload,
      signal: AbortSignal.timeout(12000),
    });

  try {
    let upstream: globalThis.Response;
    try {
      upstream = await doUpstreamFetch();
    } catch (firstErr) {
      // Single retry for transient socket/TLS/timeout errors
      await new Promise((r) => setTimeout(r, 250));
      try {
        upstream = await doUpstreamFetch();
      } catch {
        throw firstErr;
      }
    }

    const responseBuffer = Buffer.from(await upstream.arrayBuffer());
    const contentType = upstream.headers.get('content-type');
    if (contentType) {
      res.setHeader('Content-Type', contentType);
    }
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) {
      res.setHeader('Content-Range', contentRange);
    }
    res.status(upstream.status).send(responseBuffer);
  } catch (err) {
    const errObj = err as { message?: string; name?: string; cause?: { code?: string; message?: string } };
    const causeCode = errObj?.cause?.code || errObj?.name || 'FETCH_ERROR';
    const causeDetail = errObj?.cause?.message || errObj?.message || 'Upstream connection failed';
    console.error('Supabase proxy upstream error:', { host: targetUrl.host, causeCode, causeDetail });
    res.status(502).json({
      error: `Unable to reach the configured Supabase project (${targetUrl.host} — ${causeCode}). Verify in Supabase Dashboard that the project is active (not paused) and VITE_SUPABASE_URL is correct.`,
      code: 'SUPABASE_UNREACHABLE',
      host: targetUrl.host,
      reason: causeCode,
    });
  }
});

app.use(express.json({ limit: '1mb' }));

// ============================================================================
// Validation & Domain Helpers
// ============================================================================

const VALID_CATEGORIES = [
  'Technology',
  'College & University',
  'Education & Career',
  'Sports & Fitness',
  'Cultural & Entertainment',
  'Business & Entrepreneurship',
  'Social & Community',
  // Legacy categories preserved for backwards compatibility
  'Design',
  'Business',
  'Workshop',
  'Conference',
  'Community',
  'Music',
];
const VALID_MODES: EventMode[] = ['offline', 'online', 'hybrid'];
const VALID_STATUSES: EventStatus[] = ['draft', 'published', 'completed', 'cancelled'];
const VALID_PRIORITIES: AnnouncementPriority[] = ['info', 'update', 'urgent'];

function hashAuthToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function isValidEmail(email: string): boolean {
  if (!email || email.length > 254) return false;
  return /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(email);
}

function sanitizeImageUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/src/assets/images/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

function computeHealthScore(params: {
  status: EventStatus;
  eventDate: string;
  capacity: number;
  confirmed: number;
  waitlisted: number;
  checkedIn: number;
  scheduleCount: number;
}): HealthScoreBreakdown {
  const { status, eventDate, capacity, confirmed, waitlisted, checkedIn, scheduleCount } = params;
  const isCompletedOrStarted = status === 'completed' || new Date(eventDate).getTime() <= Date.now();
  const fillRate = capacity > 0 ? Math.min(100, Math.round((confirmed / capacity) * 100)) : 0;

  if (isCompletedOrStarted) {
    const attendanceRate = confirmed > 0 ? Math.min(100, Math.round((checkedIn / confirmed) * 100)) : 0;
    const capacityUtilization = capacity > 0 ? Math.min(100, Math.round((checkedIn / capacity) * 100)) : 0;
    const score = Math.round(fillRate * 0.35 + attendanceRate * 0.45 + capacityUtilization * 0.2);

    return {
      score,
      category: score >= 80 ? 'Excellent' : score >= 60 ? 'Strong' : score >= 35 ? 'Developing' : 'Needs Attention',
      mode: 'live_or_completed',
      metrics: [
        { label: 'Registration Fill', value: fillRate, weight: 35, detail: `${confirmed} / ${capacity} seats filled` },
        { label: 'Attendance Rate', value: attendanceRate, weight: 45, detail: `${checkedIn} / ${confirmed} confirmed checked in` },
        { label: 'Venue Utilization', value: capacityUtilization, weight: 20, detail: `${checkedIn} / ${capacity} capacity present` },
      ],
    };
  }

  // Upcoming event: clearly separate from attendance rate since event hasn't happened yet
  const demandScore = capacity > 0 ? Math.min(100, Math.round(((confirmed + waitlisted) / capacity) * 100)) : 0;
  const readinessScore = scheduleCount >= 3 ? 100 : scheduleCount === 2 ? 80 : scheduleCount === 1 ? 60 : 30;
  const score = Math.round(fillRate * 0.55 + demandScore * 0.25 + readinessScore * 0.2);

  return {
    score,
    category: score >= 80 ? 'Excellent' : score >= 60 ? 'Strong' : score >= 35 ? 'Developing' : 'Needs Attention',
    mode: 'upcoming',
    metrics: [
      { label: 'Registration Progress', value: fillRate, weight: 55, detail: `${confirmed} / ${capacity} seats confirmed` },
      { label: 'Total Seat Demand', value: demandScore, weight: 25, detail: `${confirmed + waitlisted} total sign-ups incl. waitlist` },
      { label: 'Schedule Readiness', value: readinessScore, weight: 20, detail: `${scheduleCount} timeline session${scheduleCount === 1 ? '' : 's'} published` },
    ],
  };
}

interface EventRow {
  id: string;
  organiser_id: string;
  organiser_name: string;
  organiser_organization: string | null;
  title: string;
  description: string;
  image_url: string | null;
  venue: string;
  event_date: string;
  end_date: string | null;
  registration_deadline: string;
  capacity: number;
  category: string;
  event_mode: EventMode | null;
  entry_fee: number | null;
  currency: string | null;
  tags: string | null;
  is_demo: number | null;
  status: EventStatus;
  confirmed_count: number;
  waitlist_count: number;
  checked_in_count: number;
  schedule_count: number;
  created_at: string;
  updated_at: string;
}

function parseTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
    }
  } catch {
    // Fallback comma-separated
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function mapEventRow(row: EventRow): EventItem {
  const confirmed = Number(row.confirmed_count || 0);
  const waitlist = Number(row.waitlist_count || 0);
  const checkedIn = Number(row.checked_in_count || 0);
  const scheduleCount = Number(row.schedule_count || 0);

  return {
    id: row.id,
    organiserId: row.organiser_id,
    organiserName: row.organiser_name,
    organiserOrganization: row.organiser_organization,
    title: row.title,
    description: row.description,
    imageUrl: row.image_url,
    venue: row.venue,
    eventDate: row.event_date,
    endDate: row.end_date ?? null,
    registrationDeadline: row.registration_deadline,
    capacity: row.capacity,
    category: row.category,
    eventMode: row.event_mode && VALID_MODES.includes(row.event_mode) ? row.event_mode : 'offline',
    entryFee: Number(row.entry_fee || 0),
    currency: row.currency || 'INR',
    tags: parseTags(row.tags),
    isDemo: Boolean(row.is_demo),
    status: row.status,
    confirmedCount: confirmed,
    waitlistCount: waitlist,
    checkedInCount: checkedIn,
    availableSeats: Math.max(0, row.capacity - confirmed),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    healthScore: computeHealthScore({
      status: row.status,
      eventDate: row.event_date,
      capacity: row.capacity,
      confirmed,
      waitlisted: waitlist,
      checkedIn,
      scheduleCount,
    }),
  };
}

const EVENT_SELECT_BASE = `
  SELECT
    e.*,
    p.full_name AS organiser_name,
    p.organization AS organiser_organization,
    (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'confirmed') AS confirmed_count,
    (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'waitlisted') AS waitlist_count,
    (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'confirmed' AND r.checked_in = 1) AS checked_in_count,
    (SELECT COUNT(*) FROM event_schedule s WHERE s.event_id = e.id) AS schedule_count
  FROM events e
  INNER JOIN profiles p ON p.id = e.organiser_id
`;

function getNonSupabaseLocalCounts(eventId: string): {
  confirmedCount: number;
  waitlistCount: number;
  checkedInCount: number;
} {
  const row = db
    .prepare(
      `SELECT
        SUM(CASE WHEN r.status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed_count,
        SUM(CASE WHEN r.status = 'waitlisted' THEN 1 ELSE 0 END) AS waitlist_count,
        SUM(CASE WHEN r.status = 'confirmed' AND r.checked_in = 1 THEN 1 ELSE 0 END) AS checked_in_count
       FROM registrations r
       INNER JOIN profiles p ON p.id = r.participant_id
       WHERE r.event_id = ? AND p.password_hash <> '!supabase'`,
    )
    .get(eventId) as {
    confirmed_count: number | null;
    waitlist_count: number | null;
    checked_in_count: number | null;
  };
  return {
    confirmedCount: Number(row?.confirmed_count || 0),
    waitlistCount: Number(row?.waitlist_count || 0),
    checkedInCount: Number(row?.checked_in_count || 0),
  };
}

function getAllNonSupabaseLocalCountsMap(): Map<
  string,
  { confirmedCount: number; waitlistCount: number; checkedInCount: number }
> {
  const rows = db
    .prepare(
      `SELECT
        r.event_id,
        SUM(CASE WHEN r.status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed_count,
        SUM(CASE WHEN r.status = 'waitlisted' THEN 1 ELSE 0 END) AS waitlist_count,
        SUM(CASE WHEN r.status = 'confirmed' AND r.checked_in = 1 THEN 1 ELSE 0 END) AS checked_in_count
       FROM registrations r
       INNER JOIN profiles p ON p.id = r.participant_id
       WHERE p.password_hash <> '!supabase'
       GROUP BY r.event_id`,
    )
    .all() as {
    event_id: string;
    confirmed_count: number | null;
    waitlist_count: number | null;
    checked_in_count: number | null;
  }[];
  const map = new Map<string, { confirmedCount: number; waitlistCount: number; checkedInCount: number }>();
  for (const r of rows) {
    map.set(r.event_id, {
      confirmedCount: Number(r.confirmed_count || 0),
      waitlistCount: Number(r.waitlist_count || 0),
      checkedInCount: Number(r.checked_in_count || 0),
    });
  }
  return map;
}

function applySupabaseCountsToEvent(
  event: EventItem,
  scheduleCount: number,
  localBase: { confirmedCount: number; waitlistCount: number; checkedInCount: number },
  sbCounts: { confirmedCount: number; waitlistCount: number; checkedInCount: number } | undefined,
): EventItem {
  const confirmed = localBase.confirmedCount + (sbCounts?.confirmedCount || 0);
  const waitlist = localBase.waitlistCount + (sbCounts?.waitlistCount || 0);
  const checkedIn = localBase.checkedInCount + (sbCounts?.checkedInCount || 0);
  return {
    ...event,
    confirmedCount: confirmed,
    waitlistCount: waitlist,
    checkedInCount: checkedIn,
    availableSeats: Math.max(0, event.capacity - confirmed),
    healthScore: computeHealthScore({
      status: event.status,
      eventDate: event.eventDate,
      capacity: event.capacity,
      confirmed,
      waitlisted: waitlist,
      checkedIn,
      scheduleCount,
    }),
  };
}

function hydrateEventSummaryForRegistration(
  eventId: string,
  sbCountsMap: Map<string, { confirmedCount: number; waitlistCount: number; checkedInCount: number }> | null,
): RegistrationItem['event'] | undefined {
  const row = db
    .prepare(
      `SELECT
        e.id, e.title, e.venue, e.event_date, e.registration_deadline, e.category, e.status, e.image_url, e.capacity,
        org.full_name AS organiser_name, org.organization AS organiser_organization
       FROM events e
       INNER JOIN profiles org ON org.id = e.organiser_id
       WHERE e.id = ?`,
    )
    .get(eventId) as
    | {
        id: string;
        title: string;
        venue: string;
        event_date: string;
        registration_deadline: string;
        category: string;
        status: EventStatus;
        image_url: string | null;
        capacity: number;
        organiser_name: string;
        organiser_organization: string | null;
      }
    | undefined;

  if (!row) return undefined;
  const localBase = getNonSupabaseLocalCounts(eventId);
  const sb = sbCountsMap?.get(eventId);
  return {
    id: row.id,
    title: row.title,
    venue: row.venue,
    eventDate: row.event_date,
    registrationDeadline: row.registration_deadline,
    category: row.category,
    status: row.status,
    imageUrl: row.image_url,
    organiserName: row.organiser_name,
    organiserOrganization: row.organiser_organization,
    capacity: row.capacity,
    confirmedCount: localBase.confirmedCount + (sb?.confirmedCount || 0),
  };
}

function getScheduleForEvent(eventId: string): ScheduleItem[] {
  const rows = db
    .prepare(
      `SELECT id, title, description, start_time, end_time, COALESCE(location, 'Main Hall') AS location, sort_order
       FROM event_schedule
       WHERE event_id = ?
       ORDER BY sort_order ASC, start_time ASC`,
    )
    .all(eventId) as {
    id: string;
    title: string;
    description: string;
    start_time: string;
    end_time: string;
    location: string;
    sort_order: number;
  }[];

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    description: r.description,
    startTime: r.start_time,
    endTime: r.end_time,
    location: r.location,
    sortOrder: r.sort_order,
  }));
}

// ============================================================================
// Authentication Routes
// ============================================================================

app.post('/api/auth/register', (req, res) => {
  if (process.env.VERCEL) {
    res.status(503).json({
      error:
        'Production deployments use Supabase Auth for permanent accounts. Verify VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Vercel and redeploy.',
      code: 'SUPABASE_AUTH_REQUIRED',
    });
    return;
  }
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
    const role: UserRole = req.body?.role === 'organiser' ? 'organiser' : 'participant';
    const organization =
      typeof req.body?.organization === 'string' && req.body.organization.trim()
        ? req.body.organization.trim().slice(0, 120)
        : null;
    const requireEmailConfirmation = Boolean(req.body?.requireEmailConfirmation);

    if (!fullName || fullName.length < 2 || fullName.length > 100) {
      res.status(400).json({ error: 'Please enter your full name (2–100 characters).', code: 'INVALID_NAME' });
      return;
    }
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Invalid email format. Please enter a valid email address.', code: 'INVALID_EMAIL_FORMAT' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters long.', code: 'WEAK_PASSWORD' });
      return;
    }

    const existing = db.prepare('SELECT id FROM profiles WHERE LOWER(email) = ?').get(email);
    if (existing) {
      res.status(409).json({
        error: 'An account with this email already exists. Try signing in instead.',
        code: 'ACCOUNT_EXISTS',
      });
      return;
    }

    const id = generateId();
    const passwordHash = hashPassword(password);
    const confirmToken = requireEmailConfirmation ? crypto.randomBytes(32).toString('hex') : null;
    const confirmTokenHash = confirmToken ? hashAuthToken(confirmToken) : null;

    db.prepare(
      `INSERT INTO profiles (id, email, password_hash, full_name, role, organization, is_demo, email_confirmed, email_confirm_token_hash)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(
      id,
      email,
      passwordHash,
      fullName,
      role,
      role === 'organiser' ? organization : null,
      requireEmailConfirmation ? 0 : 1,
      confirmTokenHash,
    );

    if (requireEmailConfirmation) {
      res.status(201).json({
        requiresEmailConfirmation: true,
        message: 'Account created! A confirmation email has been sent. Please verify your email address before signing in.',
        user: null,
      });
      return;
    }

    const { token } = createSession(id);
    setSessionCookie(res, token);

    const profile = db
      .prepare('SELECT id, email, full_name, role, organization, created_at FROM profiles WHERE id = ?')
      .get(id) as {
      id: string;
      email: string;
      full_name: string;
      role: UserRole;
      organization: string | null;
      created_at: string;
    };

    res.status(201).json({
      token,
      requiresEmailConfirmation: false,
      message: 'Account successfully created.',
      user: {
        id: profile.id,
        email: profile.email,
        fullName: profile.full_name,
        role: profile.role,
        organization: profile.organization,
        emailConfirmed: true,
        createdAt: profile.created_at,
      },
    });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Unable to create account right now. Please try again.', code: 'SERVER_ERROR' });
  }
});

app.post('/api/auth/login', (req, res) => {
  if (process.env.VERCEL) {
    res.status(503).json({
      error:
        'Production deployments use Supabase Auth for permanent accounts. Verify VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Vercel and redeploy.',
      code: 'SUPABASE_AUTH_REQUIRED',
    });
    return;
  }
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email) {
      res.status(400).json({ error: 'Please enter your email address.', code: 'INVALID_EMAIL_FORMAT' });
      return;
    }
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Invalid email format. Please enter a valid email address.', code: 'INVALID_EMAIL_FORMAT' });
      return;
    }
    if (!password) {
      res.status(400).json({ error: 'Please enter your password.', code: 'PASSWORD_REQUIRED' });
      return;
    }

    const row = db
      .prepare(
        `SELECT id, email, password_hash, full_name, role, organization, created_at,
                COALESCE(is_demo, 0) AS is_demo,
                COALESCE(email_confirmed, 1) AS email_confirmed
         FROM profiles
         WHERE LOWER(email) = ?`,
      )
      .get(email) as
      | {
          id: string;
          email: string;
          password_hash: string;
          full_name: string;
          role: UserRole;
          organization: string | null;
          created_at: string;
          is_demo: number;
          email_confirmed: number;
        }
      | undefined;

    if (!row || row.is_demo || !verifyPassword(password, row.password_hash)) {
      res.status(401).json({ error: 'Incorrect email or password.', code: 'INVALID_CREDENTIALS' });
      return;
    }

    if (!row.email_confirmed) {
      res.status(403).json({
        error: 'Email not confirmed yet. Please check your inbox and click the confirmation link before signing in.',
        code: 'EMAIL_NOT_CONFIRMED',
      });
      return;
    }

    const { token } = createSession(row.id);
    setSessionCookie(res, token);

    res.json({
      token,
      user: {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        role: row.role,
        organization: row.organization,
        emailConfirmed: true,
        createdAt: row.created_at,
      },
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Unable to sign in right now. Please try again.', code: 'SERVER_ERROR' });
  }
});

app.post('/api/auth/verify-email', (req, res) => {
  try {
    const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!rawToken) {
      res.status(400).json({ error: 'Verification token is missing or invalid.', code: 'INVALID_TOKEN' });
      return;
    }

    const tokenHash = hashAuthToken(rawToken);
    const row = db
      .prepare(
        `SELECT id, email, full_name, role, organization, created_at
         FROM profiles
         WHERE email_confirm_token_hash = ? AND COALESCE(is_demo, 0) = 0`,
      )
      .get(tokenHash) as
      | {
          id: string;
          email: string;
          full_name: string;
          role: UserRole;
          organization: string | null;
          created_at: string;
        }
      | undefined;

    if (!row) {
      res.status(400).json({
        error: 'This confirmation link is invalid or has already been used. Try signing in directly.',
        code: 'INVALID_TOKEN',
      });
      return;
    }

    db.prepare(`UPDATE profiles SET email_confirmed = 1, email_confirm_token_hash = NULL WHERE id = ?`).run(row.id);

    const { token } = createSession(row.id);
    setSessionCookie(res, token);

    res.json({
      token,
      message: 'Email verified successfully.',
      user: {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        role: row.role,
        organization: row.organization,
        emailConfirmed: true,
        createdAt: row.created_at,
      },
    });
  } catch (error) {
    console.error('Verify email error:', error);
    res.status(500).json({ error: 'Unable to verify email right now.', code: 'SERVER_ERROR' });
  }
});

app.post('/api/auth/forgot-password', (req, res) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Invalid email format. Please enter a valid email address.', code: 'INVALID_EMAIL_FORMAT' });
      return;
    }

    const row = db
      .prepare(`SELECT id FROM profiles WHERE LOWER(email) = ? AND COALESCE(is_demo, 0) = 0`)
      .get(email) as { id: string } | undefined;

    if (row) {
      const resetToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashAuthToken(resetToken);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      db.prepare(
        `UPDATE profiles
         SET password_reset_token_hash = ?, password_reset_expires_at = ?
         WHERE id = ?`,
      ).run(tokenHash, expiresAt, row.id);
    }

    // Never reveal whether an account exists or expose reset tokens in the HTTP response
    res.json({
      ok: true,
      message:
        'If an account exists for this email, password reset instructions have been initiated. On Supabase-connected deployments, check your inbox for the reset link.',
    });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ error: 'Unable to process password reset request.', code: 'SERVER_ERROR' });
  }
});

app.post('/api/auth/reset-password', (req, res) => {
  try {
    const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

    if (newPassword.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters long.', code: 'WEAK_PASSWORD' });
      return;
    }
    if (!rawToken) {
      res.status(400).json({ error: 'Password reset token is missing or expired.', code: 'INVALID_TOKEN' });
      return;
    }

    const tokenHash = hashAuthToken(rawToken);
    const row = db
      .prepare(
        `SELECT id, password_reset_expires_at
         FROM profiles
         WHERE password_reset_token_hash = ? AND COALESCE(is_demo, 0) = 0`,
      )
      .get(tokenHash) as { id: string; password_reset_expires_at: string | null } | undefined;

    if (!row || !row.password_reset_expires_at || new Date(row.password_reset_expires_at).getTime() <= Date.now()) {
      res.status(400).json({
        error: 'This password reset link is invalid or has expired. Please request a new one.',
        code: 'INVALID_TOKEN',
      });
      return;
    }

    const nextHash = hashPassword(newPassword);
    runTransaction(() => {
      db.prepare(
        `UPDATE profiles
         SET password_hash = ?, password_reset_token_hash = NULL, password_reset_expires_at = NULL, email_confirmed = 1
         WHERE id = ?`,
      ).run(nextHash, row.id);
      // Revoke existing sessions so old credentials/tokens cannot stay active
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
    });

    clearSessionCookie(res);
    res.json({
      ok: true,
      message: 'Password reset successful. You can now sign in with your new password.',
    });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ error: 'Unable to reset password right now.', code: 'SERVER_ERROR' });
  }
});

app.post('/api/auth/logout', optionalAuth, (req: AuthenticatedRequest, res) => {
  try {
    if (req.sessionToken) {
      revokeSession(req.sessionToken);
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ error: 'Logout failed.' });
  }
});

app.get('/api/auth/me', optionalAuth, (req: AuthenticatedRequest, res) => {
  if (!req.user) {
    res.json({ user: null });
    return;
  }
  res.json({ user: req.user, token: req.sessionToken });
});

// ============================================================================
// Public Event Discovery Routes
// ============================================================================

app.get('/api/events/public', optionalAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const mode = typeof req.query.mode === 'string' ? req.query.mode.trim().toLowerCase() : '';
    const fee = typeof req.query.fee === 'string' ? req.query.fee.trim().toLowerCase() : '';
    const phase = typeof req.query.phase === 'string' ? req.query.phase.trim().toLowerCase() : '';

    // 1. Fetch permanent published/completed events from Supabase PostgreSQL + read-only showcase catalog
    const [sbEvents, sbCountsMap] = await Promise.all([
      fetchPublishedEventsFromSupabase(req.supabaseAccessToken),
      fetchEventRegistrationCountsFromSupabase(req.supabaseAccessToken),
    ]);

    const localRows = db
      .prepare(
        `${EVENT_SELECT_BASE}
         WHERE e.status IN ('published', 'completed')
         ORDER BY
           CASE WHEN e.status = 'completed' THEN 1 ELSE 0 END ASC,
           CASE WHEN e.status = 'completed' THEN e.event_date END DESC,
           CASE WHEN e.status <> 'completed' THEN e.event_date END ASC`,
      )
      .all() as unknown as EventRow[];

    const localBaseCountsMap = sbCountsMap ? getAllNonSupabaseLocalCountsMap() : null;

    // Merge Supabase events first (authoritative), then demo/local events not already in Supabase
    const mergedMap = new Map<string, EventItem>();
    for (const ev of sbEvents) {
      const sbCount = sbCountsMap?.get(ev.id);
      const hydrated = applySupabaseCountsToEvent(
        ev,
        ev.schedule?.length || 0,
        { confirmedCount: 0, waitlistCount: 0, checkedInCount: 0 },
        sbCount,
      );
      mergedMap.set(ev.id, hydrated);
    }

    for (const row of localRows) {
      if (mergedMap.has(row.id)) continue;
      // On Vercel production, only merge read-only seeded demo catalog rows (never stale ephemeral /tmp user events)
      if (process.env.VERCEL && !row.is_demo) continue;
      let mapped = mapEventRow(row);
      if (sbCountsMap && localBaseCountsMap) {
        const localBase = localBaseCountsMap.get(row.id) || { confirmedCount: 0, waitlistCount: 0, checkedInCount: 0 };
        mapped = applySupabaseCountsToEvent(mapped, Number(row.schedule_count || 0), localBase, sbCountsMap.get(row.id));
      }
      mergedMap.set(row.id, mapped);
    }

    const nowMs = Date.now();
    const filteredEvents = Array.from(mergedMap.values()).filter((ev) => {
      if (category && category !== 'All' && ev.category !== category) return false;
      if (mode && VALID_MODES.includes(mode as EventMode) && ev.eventMode !== mode) return false;
      if (fee === 'free' && Number(ev.entryFee || 0) !== 0) return false;
      if (fee === 'paid' && Number(ev.entryFee || 0) <= 0) return false;
      if (search) {
        const haystack = [
          ev.title,
          ev.description,
          ev.venue,
          ev.organiserName,
          ...(ev.tags || []),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(search)) return false;
      }
      if (phase && phase !== 'all') {
        const start = new Date(ev.eventDate).getTime();
        const end = ev.endDate ? new Date(ev.endDate).getTime() : start + 4 * 60 * 60 * 1000;
        const computed =
          ev.status === 'completed' || nowMs > end
            ? 'completed'
            : nowMs >= start && nowMs <= end
              ? 'ongoing'
              : 'upcoming';
        if (computed !== phase) return false;
      }
      return true;
    });

    filteredEvents.sort((a, b) => {
      const aComp = a.status === 'completed' ? 1 : 0;
      const bComp = b.status === 'completed' ? 1 : 0;
      if (aComp !== bComp) return aComp - bComp;
      const aTime = new Date(a.eventDate).getTime();
      const bTime = new Date(b.eventDate).getTime();
      return aComp === 1 ? bTime - aTime : aTime - bTime;
    });

    const userRegistrations = new Map<string, RegistrationItem>();
    if (req.user) {
      if (req.supabaseAccessToken) {
        try {
          const sbRegs = await fetchMyRegistrationsFromSupabase(req.supabaseAccessToken, req.user.id);
          for (const reg of sbRegs) {
            userRegistrations.set(reg.eventId, reg);
          }
        } catch (err) {
          if (err instanceof SupabaseRegistrationError && err.code === 'MIGRATION_REQUIRED') {
            console.warn('Supabase persistent_registrations table not yet initialized.');
          } else {
            throw err;
          }
        }
      } else {
        const myRows = db
          .prepare(
            `SELECT r.*, c.certificate_code
             FROM registrations r
             LEFT JOIN certificates c ON c.registration_id = r.id
             WHERE r.participant_id = ?`,
          )
          .all(req.user.id) as {
          id: string;
          event_id: string;
          participant_id: string;
          registration_code: string;
          qr_token: string | null;
          status: RegistrationStatus;
          waitlist_position: number | null;
          checked_in: number;
          checked_in_at: string | null;
          registered_at: string;
          certificate_code: string | null;
        }[];

        for (const r of myRows) {
          userRegistrations.set(r.event_id, {
            id: r.id,
            eventId: r.event_id,
            participantId: r.participant_id,
            registrationCode: r.registration_code,
            qrToken: r.qr_token,
            status: r.status,
            waitlistPosition: r.waitlist_position,
            checkedIn: Boolean(r.checked_in),
            checkedInAt: r.checked_in_at,
            registeredAt: r.registered_at,
            certificateCode: r.certificate_code,
          });
        }
      }
    }

    const events = filteredEvents.map((ev) => ({
      ...ev,
      myRegistration: userRegistrations.get(ev.id) ?? null,
    }));

    res.json({ events });
  } catch (error) {
    console.error('Public events error:', error);
    res.status(500).json({ error: 'Failed to load events.' });
  }
});

app.get('/api/events/public/:id', optionalAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const eventId = req.params.id;
    const sbEvent = await fetchSingleEventFromSupabase(eventId, req.supabaseAccessToken);
    let event: EventItem | null = null;
    let isSupabaseOwnedEvent = false;
    let scheduleCount = 0;

    if (sbEvent) {
      const isOwner = req.user?.id === sbEvent.organiserId;
      if (sbEvent.status === 'draft' && !isOwner) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      event = sbEvent;
      isSupabaseOwnedEvent = true;
      scheduleCount = sbEvent.schedule?.length || 0;
    } else {
      const row = db
        .prepare(`${EVENT_SELECT_BASE} WHERE e.id = ?`)
        .get(eventId) as unknown as EventRow | undefined;

      if (!row || (process.env.VERCEL && !row.is_demo)) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }

      const isOwner = req.user?.id === row.organiser_id;
      if (row.status === 'draft' && !isOwner) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }

      event = mapEventRow(row);
      event.schedule = getScheduleForEvent(event.id);
      scheduleCount = Number(row.schedule_count || event.schedule.length);
    }

    const sbCountsMap = await fetchEventRegistrationCountsFromSupabase(req.supabaseAccessToken);
    if (sbCountsMap) {
      const localBase = isSupabaseOwnedEvent
        ? { confirmedCount: 0, waitlistCount: 0, checkedInCount: 0 }
        : getNonSupabaseLocalCounts(event.id);
      event = {
        ...applySupabaseCountsToEvent(event, scheduleCount, localBase, sbCountsMap.get(event.id)),
        schedule: event.schedule,
      };
    }

    if (req.user) {
      if (req.supabaseAccessToken) {
        try {
          const sbRegs = await fetchMyRegistrationsFromSupabase(req.supabaseAccessToken, req.user.id, event.id);
          event.myRegistration = sbRegs[0] ?? null;
        } catch (err) {
          if (err instanceof SupabaseRegistrationError && err.code === 'MIGRATION_REQUIRED') {
            event.myRegistration = null;
          } else {
            throw err;
          }
        }
      } else {
        const regRow = db
          .prepare(
            `SELECT r.*, c.certificate_code
             FROM registrations r
             LEFT JOIN certificates c ON c.registration_id = r.id
             WHERE r.event_id = ? AND r.participant_id = ?`,
          )
          .get(event.id, req.user.id) as
          | {
              id: string;
              event_id: string;
              participant_id: string;
              registration_code: string;
              qr_token: string | null;
              status: RegistrationStatus;
              waitlist_position: number | null;
              checked_in: number;
              checked_in_at: string | null;
              registered_at: string;
              certificate_code: string | null;
            }
          | undefined;

        if (regRow) {
          event.myRegistration = {
            id: regRow.id,
            eventId: regRow.event_id,
            participantId: regRow.participant_id,
            registrationCode: regRow.registration_code,
            qrToken: regRow.qr_token,
            status: regRow.status,
            waitlistPosition: regRow.waitlist_position,
            checkedIn: Boolean(regRow.checked_in),
            checkedInAt: regRow.checked_in_at,
            registeredAt: regRow.registered_at,
            certificateCode: regRow.certificate_code,
          };
        } else {
          event.myRegistration = null;
        }
      }
    }

    res.json({ event });
  } catch (error) {
    console.error('Event detail error:', error);
    res.status(500).json({ error: 'Failed to load event details.' });
  }
});

// ============================================================================
// Participant Registration, Waitlist, Announcements & Certificates Routes
// ============================================================================

app.post('/api/events/:id/register', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const user = req.user!;
    const eventId = req.params.id;

    // Validate event eligibility before persisting (check Supabase PostgreSQL first, then demo catalog)
    const sbEvent = await fetchSingleEventFromSupabase(eventId, req.supabaseAccessToken);
    let eventMeta:
      | {
          id: string;
          organiser_id: string;
          title: string;
          status: EventStatus;
          capacity: number;
          registration_deadline: string;
          fromSupabase: boolean;
        }
      | undefined;

    if (sbEvent) {
      eventMeta = {
        id: sbEvent.id,
        organiser_id: sbEvent.organiserId,
        title: sbEvent.title,
        status: sbEvent.status,
        capacity: sbEvent.capacity,
        registration_deadline: sbEvent.registrationDeadline,
        fromSupabase: true,
      };
    } else {
      const localMeta = db
        .prepare('SELECT id, organiser_id, title, status, capacity, registration_deadline FROM events WHERE id = ?')
        .get(eventId) as
        | {
            id: string;
            organiser_id: string;
            title: string;
            status: EventStatus;
            capacity: number;
            registration_deadline: string;
          }
        | undefined;
      if (localMeta) {
        eventMeta = { ...localMeta, fromSupabase: false };
      }
    }

    if (!eventMeta) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    if (eventMeta.status !== 'published') {
      res.status(400).json({ error: 'This event is not currently accepting registrations.' });
      return;
    }
    if (new Date(eventMeta.registration_deadline).getTime() < Date.now()) {
      res.status(400).json({ error: 'The registration deadline for this event has passed.' });
      return;
    }

    // Permanent Supabase PostgreSQL source of truth when authenticated via Supabase Auth
    if (req.supabaseAccessToken) {
      const localBaseCount = eventMeta.fromSupabase ? 0 : getNonSupabaseLocalCounts(eventId).confirmedCount;
      const registration = await registerForEventInSupabase(req.supabaseAccessToken, {
        eventId: eventMeta.id,
        organiserId: eventMeta.organiser_id,
        capacity: eventMeta.capacity,
        baseConfirmedCount: localBaseCount,
        participantName: user.fullName,
        participantEmail: user.email,
      });

      notifyOrganiserUpdate(eventMeta.organiser_id, { type: 'registration_created', eventId });
      res.status(201).json({ registration, storage: 'supabase' });
      return;
    }

    const outcome = runTransaction(() => {
      const existing = db
        .prepare('SELECT id, status FROM registrations WHERE event_id = ? AND participant_id = ?')
        .get(eventId, user.id) as { id: string; status: RegistrationStatus } | undefined;

      if (existing && (existing.status === 'confirmed' || existing.status === 'waitlisted')) {
        return {
          errorStatus: 409,
          error:
            existing.status === 'confirmed'
              ? 'You are already registered for this event.'
              : 'You are already on the waiting list for this event.',
        } as const;
      }

      const confirmedCountRow = db
        .prepare(`SELECT COUNT(*) as count FROM registrations WHERE event_id = ? AND status = 'confirmed'`)
        .get(eventId) as { count: number };

      const hasSeat = confirmedCountRow.count < eventMeta.capacity;
      const status: RegistrationStatus = hasSeat ? 'confirmed' : 'waitlisted';
      const qrToken = hasSeat ? generateQrToken() : null;

      let waitlistPosition: number | null = null;
      if (!hasSeat) {
        const maxPosRow = db
          .prepare(`SELECT COALESCE(MAX(waitlist_position), 0) as max_pos FROM registrations WHERE event_id = ? AND status = 'waitlisted'`)
          .get(eventId) as { max_pos: number };
        waitlistPosition = maxPosRow.max_pos + 1;
      }

      let regId: string;
      if (existing && existing.status === 'cancelled') {
        regId = existing.id;
        db.prepare(
          `UPDATE registrations
           SET status = ?, qr_token = ?, waitlist_position = ?, checked_in = 0, checked_in_at = NULL,
               registered_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
           WHERE id = ?`,
        ).run(status, qrToken, waitlistPosition, regId);
      } else {
        regId = generateId();
        const regCode = generateRegistrationCode();
        db.prepare(
          `INSERT INTO registrations (id, event_id, participant_id, registration_code, qr_token, status, waitlist_position)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(regId, eventId, user.id, regCode, qrToken, status, waitlistPosition);
      }

      const created = db.prepare('SELECT * FROM registrations WHERE id = ?').get(regId) as {
        id: string;
        event_id: string;
        participant_id: string;
        registration_code: string;
        qr_token: string | null;
        status: RegistrationStatus;
        waitlist_position: number | null;
        checked_in: number;
        checked_in_at: string | null;
        registered_at: string;
      };

      return {
        organiserId: eventMeta.organiser_id,
        registration: {
          id: created.id,
          eventId: created.event_id,
          participantId: created.participant_id,
          registrationCode: created.registration_code,
          qrToken: created.qr_token,
          status: created.status,
          waitlistPosition: created.waitlist_position,
          checkedIn: Boolean(created.checked_in),
          checkedInAt: created.checked_in_at,
          registeredAt: created.registered_at,
        },
      } as const;
    });

    if ('error' in outcome && outcome.error) {
      res.status(outcome.errorStatus ?? 400).json({ error: outcome.error });
      return;
    }

    notifyOrganiserUpdate(outcome.organiserId, { type: 'registration_created', eventId });
    res.status(201).json({ registration: outcome.registration });
  } catch (error) {
    if (error instanceof SupabaseRegistrationError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    console.error('Register for event error:', error);
    res.status(500).json({ error: 'Unable to complete registration. Please try again.' });
  }
});

app.post('/api/registrations/:id/cancel', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const user = req.user!;
    const regId = req.params.id;

    // Permanent Supabase PostgreSQL source of truth when authenticated via Supabase Auth
    if (req.supabaseAccessToken) {
      const myRegs = await fetchMyRegistrationsFromSupabase(req.supabaseAccessToken, user.id);
      const target = myRegs.find((r) => r.id === regId);
      if (!target) {
        res.status(404).json({ error: 'Registration not found.' });
        return;
      }

      const sbEvent = await fetchSingleEventFromSupabase(target.eventId, req.supabaseAccessToken);
      const localEvent = sbEvent
        ? undefined
        : (db
            .prepare('SELECT id, title, capacity, organiser_id, status FROM events WHERE id = ?')
            .get(target.eventId) as
            | { id: string; title: string; capacity: number; organiser_id: string; status: EventStatus }
            | undefined);

      const eventStatus = sbEvent?.status ?? localEvent?.status;
      if (eventStatus === 'completed') {
        res.status(400).json({ error: 'Completed event registrations cannot be cancelled.' });
        return;
      }

      const baseConfirmedCount = sbEvent ? 0 : getNonSupabaseLocalCounts(target.eventId).confirmedCount;
      const result = await cancelRegistrationInSupabase(req.supabaseAccessToken, {
        registrationId: regId,
        capacity: sbEvent?.capacity || localEvent?.capacity || 100,
        baseConfirmedCount,
        eventTitle: sbEvent?.title || localEvent?.title || 'Event',
      });

      const organiserId = sbEvent?.organiserId || localEvent?.organiser_id;
      if (organiserId) {
        notifyOrganiserUpdate(organiserId, {
          type: 'registration_cancelled',
          eventId: target.eventId,
        });
      }
      res.json({ ok: true, waitlistPromoted: result.waitlistPromoted, storage: 'supabase' });
      return;
    }

    const outcome = runTransaction(() => {
      const reg = db
        .prepare(
          `SELECT r.*, e.title AS event_title, e.capacity, e.organiser_id, e.status AS event_status
           FROM registrations r
           INNER JOIN events e ON e.id = r.event_id
           WHERE r.id = ? AND r.participant_id = ?`,
        )
        .get(regId, user.id) as
        | {
            id: string;
            event_id: string;
            status: RegistrationStatus;
            checked_in: number;
            event_title: string;
            capacity: number;
            organiser_id: string;
            event_status: EventStatus;
          }
        | undefined;

      if (!reg) {
        return { errorStatus: 404, error: 'Registration not found.' } as const;
      }
      if (reg.status === 'cancelled') {
        return { errorStatus: 400, error: 'Registration is already cancelled.' } as const;
      }
      if (reg.checked_in) {
        return { errorStatus: 400, error: 'Checked-in registrations cannot be cancelled.' } as const;
      }
      if (reg.event_status === 'completed') {
        return { errorStatus: 400, error: 'Completed event registrations cannot be cancelled.' } as const;
      }

      const wasConfirmed = reg.status === 'confirmed';

      db.prepare(
        `UPDATE registrations
         SET status = 'cancelled', qr_token = NULL, waitlist_position = NULL
         WHERE id = ?`,
      ).run(reg.id);

      let promotedParticipantId: string | null = null;

      if (wasConfirmed) {
        // Verify capacity is not exceeded before promoting the next waitlisted participant
        const confirmedNow = db
          .prepare(`SELECT COUNT(*) as count FROM registrations WHERE event_id = ? AND status = 'confirmed'`)
          .get(reg.event_id) as { count: number };

        if (confirmedNow.count < reg.capacity) {
          const nextInLine = db
            .prepare(
              `SELECT id, participant_id
               FROM registrations
               WHERE event_id = ? AND status = 'waitlisted'
               ORDER BY waitlist_position ASC, registered_at ASC
               LIMIT 1`,
            )
            .get(reg.event_id) as { id: string; participant_id: string } | undefined;

          if (nextInLine) {
            const newQrToken = generateQrToken();
            db.prepare(
              `UPDATE registrations
               SET status = 'confirmed', qr_token = ?, waitlist_position = NULL
               WHERE id = ?`,
            ).run(newQrToken, nextInLine.id);

            promotedParticipantId = nextInLine.participant_id;

            db.prepare(
              `INSERT INTO notifications (id, user_id, event_id, type, title, message)
               VALUES (?, ?, ?, 'waitlist_promoted', ?, ?)`,
            ).run(
              generateId(),
              nextInLine.participant_id,
              reg.event_id,
              `Seat Confirmed: ${reg.event_title}`,
              `A seat opened up and you have been automatically promoted from the waitlist. Your digital QR entry pass is now ready.`,
            );
          }
        }
      }

      // Re-sequence remaining waitlisted positions cleanly
      const remainingWaitlist = db
        .prepare(
          `SELECT id FROM registrations
           WHERE event_id = ? AND status = 'waitlisted'
           ORDER BY waitlist_position ASC, registered_at ASC`,
        )
        .all(reg.event_id) as { id: string }[];

      const updatePos = db.prepare('UPDATE registrations SET waitlist_position = ? WHERE id = ?');
      remainingWaitlist.forEach((item, index) => {
        updatePos.run(index + 1, item.id);
      });

      return {
        organiserId: reg.organiser_id,
        eventId: reg.event_id,
        promoted: Boolean(promotedParticipantId),
      } as const;
    });

    if ('error' in outcome && outcome.error) {
      res.status(outcome.errorStatus ?? 400).json({ error: outcome.error });
      return;
    }

    notifyOrganiserUpdate(outcome.organiserId, { type: 'registration_cancelled', eventId: outcome.eventId });
    res.json({ ok: true, waitlistPromoted: outcome.promoted });
  } catch (error) {
    if (error instanceof SupabaseRegistrationError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    console.error('Cancel registration error:', error);
    res.status(500).json({ error: 'Unable to cancel registration.' });
  }
});

app.get('/api/registrations/mine', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    if (req.supabaseAccessToken) {
      const [sbRegs, sbCountsMap, sbCerts, sbPublishedEvents] = await Promise.all([
        fetchMyRegistrationsFromSupabase(req.supabaseAccessToken, req.user!.id),
        fetchEventRegistrationCountsFromSupabase(req.supabaseAccessToken),
        fetchParticipantCertificatesFromSupabase(req.supabaseAccessToken, req.user!.id),
        fetchPublishedEventsFromSupabase(req.supabaseAccessToken),
      ]);

      const sbEventMap = new Map(sbPublishedEvents.map((e) => [e.id, e]));
      const sbCertByEvent = new Map(sbCerts.map((c) => [c.eventId, c.certificateCode]));

      // Hydrate any missing UUID event directly (e.g. cancelled event)
      for (const reg of sbRegs) {
        if (isUuid(reg.eventId) && !sbEventMap.has(reg.eventId)) {
          const single = await fetchSingleEventFromSupabase(reg.eventId, req.supabaseAccessToken);
          if (single) sbEventMap.set(single.id, single);
        }
      }

      const registrations: RegistrationItem[] = sbRegs.map((reg) => {
        const sbEv = sbEventMap.get(reg.eventId);
        const sbCount = sbCountsMap?.get(reg.eventId);
        const eventSummary: RegistrationItem['event'] | undefined = sbEv
          ? {
              id: sbEv.id,
              title: sbEv.title,
              venue: sbEv.venue,
              eventDate: sbEv.eventDate,
              registrationDeadline: sbEv.registrationDeadline,
              category: sbEv.category,
              status: sbEv.status,
              imageUrl: sbEv.imageUrl,
              organiserName: sbEv.organiserName,
              organiserOrganization: sbEv.organiserOrganization,
              capacity: sbEv.capacity,
              confirmedCount: sbCount?.confirmedCount || 0,
            }
          : hydrateEventSummaryForRegistration(reg.eventId, sbCountsMap);

        return {
          ...reg,
          participantName: reg.participantName || req.user!.fullName,
          participantEmail: reg.participantEmail || req.user!.email,
          certificateCode: sbCertByEvent.get(reg.eventId) ?? null,
          event: eventSummary,
        };
      });

      res.json({ registrations, storage: 'supabase' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT
          r.*,
          e.title AS event_title,
          e.venue AS event_venue,
          e.event_date AS event_date,
          e.registration_deadline AS event_deadline,
          e.category AS event_category,
          e.status AS event_status,
          e.image_url AS event_image_url,
          e.capacity AS event_capacity,
          org.full_name AS organiser_name,
          org.organization AS organiser_organization,
          (SELECT COUNT(*) FROM registrations r2 WHERE r2.event_id = e.id AND r2.status = 'confirmed') AS event_confirmed_count,
          c.certificate_code AS certificate_code
        FROM registrations r
        INNER JOIN events e ON e.id = r.event_id
        INNER JOIN profiles org ON org.id = e.organiser_id
        LEFT JOIN certificates c ON c.registration_id = r.id
        WHERE r.participant_id = ?
        ORDER BY r.registered_at DESC`,
      )
      .all(req.user!.id) as {
      id: string;
      event_id: string;
      participant_id: string;
      registration_code: string;
      qr_token: string | null;
      status: RegistrationStatus;
      waitlist_position: number | null;
      checked_in: number;
      checked_in_at: string | null;
      registered_at: string;
      event_title: string;
      event_venue: string;
      event_date: string;
      event_deadline: string;
      event_category: string;
      event_status: EventStatus;
      event_image_url: string | null;
      event_capacity: number;
      organiser_name: string;
      organiser_organization: string | null;
      event_confirmed_count: number;
      certificate_code: string | null;
    }[];

    const registrations: RegistrationItem[] = rows.map((r) => ({
      id: r.id,
      eventId: r.event_id,
      participantId: r.participant_id,
      participantName: req.user!.fullName,
      participantEmail: req.user!.email,
      registrationCode: r.registration_code,
      qrToken: r.qr_token,
      status: r.status,
      waitlistPosition: r.waitlist_position,
      checkedIn: Boolean(r.checked_in),
      checkedInAt: r.checked_in_at,
      registeredAt: r.registered_at,
      certificateCode: r.certificate_code,
      event: {
        id: r.event_id,
        title: r.event_title,
        venue: r.event_venue,
        eventDate: r.event_date,
        registrationDeadline: r.event_deadline,
        category: r.event_category,
        status: r.event_status,
        imageUrl: r.event_image_url,
        organiserName: r.organiser_name,
        organiserOrganization: r.organiser_organization,
        capacity: r.event_capacity,
        confirmedCount: r.event_confirmed_count,
      },
    }));

    res.json({ registrations });
  } catch (error) {
    if (error instanceof SupabaseRegistrationError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    console.error('My registrations error:', error);
    res.status(500).json({ error: 'Failed to load your registrations.' });
  }
});

app.get('/api/participant/announcements', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    if (req.supabaseAccessToken) {
      const [sbAnns, sbRegs] = await Promise.all([
        fetchParticipantAnnouncementsFromSupabase(req.supabaseAccessToken),
        fetchMyRegistrationsFromSupabase(req.supabaseAccessToken, req.user!.id).catch(() => []),
      ]);

      const activeDemoEventIds = sbRegs
        .filter((r) => (r.status === 'confirmed' || r.status === 'waitlisted') && !isUuid(r.eventId))
        .map((r) => r.eventId);

      const merged = [...sbAnns];
      if (activeDemoEventIds.length > 0) {
        const placeholders = activeDemoEventIds.map(() => '?').join(', ');
        const demoRows = db
          .prepare(
            `SELECT a.*, e.title AS event_title, p.full_name AS organiser_name
             FROM announcements a
             INNER JOIN events e ON e.id = a.event_id
             INNER JOIN profiles p ON p.id = a.organiser_id
             WHERE a.event_id IN (${placeholders})
             ORDER BY a.created_at DESC`,
          )
          .all(...activeDemoEventIds) as {
          id: string;
          event_id: string;
          event_title: string;
          organiser_id: string;
          organiser_name: string;
          title: string;
          message: string;
          priority: AnnouncementPriority;
          created_at: string;
        }[];

        for (const a of demoRows) {
          merged.push({
            id: a.id,
            eventId: a.event_id,
            eventTitle: a.event_title,
            organiserId: a.organiser_id,
            organiserName: a.organiser_name,
            title: a.title,
            message: a.message,
            priority: a.priority,
            createdAt: a.created_at,
          });
        }
      }

      merged.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      res.json({ announcements: merged, storage: 'supabase' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT a.*, e.title AS event_title, p.full_name AS organiser_name
         FROM announcements a
         INNER JOIN events e ON e.id = a.event_id
         INNER JOIN profiles p ON p.id = a.organiser_id
         WHERE EXISTS (
           SELECT 1 FROM registrations r
           WHERE r.event_id = a.event_id
             AND r.participant_id = ?
             AND r.status IN ('confirmed', 'waitlisted')
         )
         ORDER BY a.created_at DESC`,
      )
      .all(req.user!.id) as {
      id: string;
      event_id: string;
      event_title: string;
      organiser_id: string;
      organiser_name: string;
      title: string;
      message: string;
      priority: AnnouncementPriority;
      created_at: string;
    }[];

    res.json({
      announcements: rows.map((a) => ({
        id: a.id,
        eventId: a.event_id,
        eventTitle: a.event_title,
        organiserId: a.organiser_id,
        organiserName: a.organiser_name,
        title: a.title,
        message: a.message,
        priority: a.priority,
        createdAt: a.created_at,
      })),
    });
  } catch (error) {
    console.error('Participant announcements error:', error);
    res.status(500).json({ error: 'Failed to load announcements.' });
  }
});

app.get('/api/participant/notifications', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    if (req.supabaseAccessToken) {
      const notifications = await fetchNotificationsFromSupabase(req.supabaseAccessToken, req.user!.id);
      res.json({ notifications, storage: 'supabase' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT id, user_id, event_id, type, title, message, is_read, created_at
         FROM notifications
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 50`,
      )
      .all(req.user!.id) as {
      id: string;
      user_id: string;
      event_id: string | null;
      type: string;
      title: string;
      message: string;
      is_read: number;
      created_at: string;
    }[];

    res.json({
      notifications: rows.map((n) => ({
        id: n.id,
        userId: n.user_id,
        eventId: n.event_id,
        type: n.type,
        title: n.title,
        message: n.message,
        isRead: Boolean(n.is_read),
        createdAt: n.created_at,
      })),
    });
  } catch (error) {
    console.error('Notifications error:', error);
    res.status(500).json({ error: 'Failed to load notifications.' });
  }
});

app.post('/api/participant/notifications/read', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    if (req.supabaseAccessToken) {
      await markNotificationsReadInSupabase(req.supabaseAccessToken, req.user!.id);
      res.json({ ok: true, storage: 'supabase' });
      return;
    }
    db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.user!.id);
    res.json({ ok: true });
  } catch (error) {
    console.error('Mark notifications read error:', error);
    res.status(500).json({ error: 'Failed to update notifications.' });
  }
});

app.get('/api/participant/certificates', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    if (req.supabaseAccessToken) {
      const certificates = await fetchParticipantCertificatesFromSupabase(req.supabaseAccessToken, req.user!.id);
      res.json({ certificates, storage: 'supabase' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT
          c.id, c.registration_id, c.event_id, c.certificate_code, c.issued_at,
          COALESCE(c.template, 'classic') AS template,
          COALESCE(c.status, 'active') AS status,
          c.revoked_at, c.revoked_reason,
          e.title AS event_title, e.event_date, e.venue,
          org.full_name AS organiser_name, org.organization AS organiser_organization,
          part.full_name AS participant_name
         FROM certificates c
         INNER JOIN registrations r ON r.id = c.registration_id
         INNER JOIN events e ON e.id = c.event_id
         INNER JOIN profiles org ON org.id = e.organiser_id
         INNER JOIN profiles part ON part.id = c.participant_id
         WHERE c.participant_id = ? AND r.checked_in = 1 AND COALESCE(c.status, 'active') = 'active'
         ORDER BY c.issued_at DESC`,
      )
      .all(req.user!.id) as {
      id: string;
      registration_id: string;
      event_id: string;
      certificate_code: string;
      issued_at: string;
      template: 'classic' | 'modern' | 'minimal';
      status: 'active' | 'revoked';
      revoked_at: string | null;
      revoked_reason: string | null;
      event_title: string;
      event_date: string;
      venue: string;
      organiser_name: string;
      organiser_organization: string | null;
      participant_name: string;
    }[];

    res.json({
      certificates: rows.map((c) => ({
        id: c.id,
        registrationId: c.registration_id,
        eventId: c.event_id,
        eventTitle: c.event_title,
        eventDate: c.event_date,
        venue: c.venue,
        participantName: c.participant_name,
        organiserName: c.organiser_name,
        organiserOrganization: c.organiser_organization,
        certificateCode: c.certificate_code,
        template: c.template,
        status: c.status,
        issuedAt: c.issued_at,
        revokedAt: c.revoked_at,
        revokedReason: c.revoked_reason,
      })),
    });
  } catch (error) {
    console.error('Certificates error:', error);
    res.status(500).json({ error: 'Failed to load certificates.' });
  }
});

// ============================================================================
// Organiser / Admin Routes (Strictly Server-Protected via requireRole('organiser'))
// ============================================================================

app.get('/api/organiser/stream', requireAuth, requireRole('organiser'), (req: AuthenticatedRequest, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const clientId = generateId();
  registerOrganiserStream(clientId, req.user!.id, res);
  res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unregisterOrganiserStream(clientId);
  });
});

app.get('/api/organiser/events', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
  try {
    const includeDemo = req.query.includeDemo === 'true';

    if (req.supabaseAccessToken) {
      const [sbEvents, sbCountsMap] = await Promise.all([
        fetchOrganiserEventsFromSupabase(req.supabaseAccessToken, req.user!.id),
        fetchEventRegistrationCountsFromSupabase(req.supabaseAccessToken),
      ]);

      const hydratedSbEvents = sbEvents.map((ev) =>
        applySupabaseCountsToEvent(
          ev,
          ev.schedule?.length || 0,
          { confirmedCount: 0, waitlistCount: 0, checkedInCount: 0 },
          sbCountsMap?.get(ev.id),
        ),
      );

      const events: EventItem[] = [...hydratedSbEvents];
      if (includeDemo) {
        const localBaseCountsMap = sbCountsMap ? getAllNonSupabaseLocalCountsMap() : null;
        const demoRows = db
          .prepare(`${EVENT_SELECT_BASE} WHERE COALESCE(e.is_demo, 0) = 1 ORDER BY e.event_date DESC`)
          .all() as unknown as EventRow[];
        for (const row of demoRows) {
          let mapped = mapEventRow(row);
          if (sbCountsMap && localBaseCountsMap) {
            const localBase = localBaseCountsMap.get(row.id) || { confirmedCount: 0, waitlistCount: 0, checkedInCount: 0 };
            mapped = applySupabaseCountsToEvent(mapped, Number(row.schedule_count || 0), localBase, sbCountsMap.get(row.id));
          }
          events.push({ ...mapped, schedule: getScheduleForEvent(row.id) });
        }
      }

      res.json({ events, storage: 'supabase' });
      return;
    }

    const rows = includeDemo
      ? (db
          .prepare(
            `${EVENT_SELECT_BASE}
             WHERE e.organiser_id = ? OR COALESCE(e.is_demo, 0) = 1
             ORDER BY COALESCE(e.is_demo, 0) ASC, e.event_date DESC`,
          )
          .all(req.user!.id) as unknown as EventRow[])
      : (db
          .prepare(`${EVENT_SELECT_BASE} WHERE e.organiser_id = ? ORDER BY e.created_at DESC`)
          .all(req.user!.id) as unknown as EventRow[]);

    const sbCountsMap = await fetchEventRegistrationCountsFromSupabase(req.supabaseAccessToken);
    const localBaseCountsMap = sbCountsMap ? getAllNonSupabaseLocalCountsMap() : null;

    const events = rows.map((row) => {
      let mapped = mapEventRow(row);
      if (sbCountsMap && localBaseCountsMap) {
        const localBase = localBaseCountsMap.get(row.id) || { confirmedCount: 0, waitlistCount: 0, checkedInCount: 0 };
        mapped = applySupabaseCountsToEvent(mapped, Number(row.schedule_count || 0), localBase, sbCountsMap.get(row.id));
      }
      return {
        ...mapped,
        schedule: getScheduleForEvent(row.id),
      };
    });

    res.json({ events });
  } catch (error) {
    if (error instanceof SupabaseRegistrationError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    console.error('Organiser events error:', error);
    res.status(500).json({ error: 'Failed to load your events.' });
  }
});

function validateEventPayload(body: Record<string, unknown>) {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  const venue = typeof body.venue === 'string' ? body.venue.trim() : '';
  const eventDate = typeof body.eventDate === 'string' ? body.eventDate.trim() : '';
  const rawEndDate = typeof body.endDate === 'string' ? body.endDate.trim() : '';
  const registrationDeadline = typeof body.registrationDeadline === 'string' ? body.registrationDeadline.trim() : '';
  const capacity = Number(body.capacity);
  const category = typeof body.category === 'string' && VALID_CATEGORIES.includes(body.category) ? body.category : 'Technology';
  const eventMode: EventMode =
    typeof body.eventMode === 'string' && VALID_MODES.includes(body.eventMode as EventMode)
      ? (body.eventMode as EventMode)
      : 'offline';
  const rawFee = body.entryFee === undefined || body.entryFee === '' ? 0 : Number(body.entryFee);
  const currency = typeof body.currency === 'string' && ['INR', 'USD', 'EUR', 'GBP'].includes(body.currency) ? body.currency : 'INR';
  const status: EventStatus =
    typeof body.status === 'string' && VALID_STATUSES.includes(body.status as EventStatus)
      ? (body.status as EventStatus)
      : 'draft';
  const imageUrl = sanitizeImageUrl(body.imageUrl);

  const rawTags = Array.isArray(body.tags)
    ? body.tags
    : typeof body.tags === 'string'
      ? body.tags.split(',')
      : [];
  const tags = Array.from(
    new Set(
      rawTags
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.trim().slice(0, 32))
        .filter(Boolean),
    ),
  ).slice(0, 8);

  if (!title || title.length < 3 || title.length > 140) {
    return { error: 'Event title must be between 3 and 140 characters.' } as const;
  }
  if (!description || description.length < 10) {
    return { error: 'Event description must be at least 10 characters.' } as const;
  }
  if (!venue || venue.length < 3) {
    return { error: 'Please provide a valid venue.' } as const;
  }
  if (!eventDate || Number.isNaN(new Date(eventDate).getTime())) {
    return { error: 'Please provide a valid event date and time.' } as const;
  }
  let endDateIso: string | null = null;
  if (rawEndDate) {
    const parsedEnd = new Date(rawEndDate);
    if (Number.isNaN(parsedEnd.getTime())) {
      return { error: 'Please provide a valid event end date and time.' } as const;
    }
    if (parsedEnd.getTime() < new Date(eventDate).getTime()) {
      return { error: 'Event end date cannot be earlier than the start date.' } as const;
    }
    endDateIso = parsedEnd.toISOString();
  }
  if (!registrationDeadline || Number.isNaN(new Date(registrationDeadline).getTime())) {
    return { error: 'Please provide a valid registration deadline.' } as const;
  }
  if (new Date(registrationDeadline).getTime() > new Date(eventDate).getTime()) {
    return { error: 'Registration deadline cannot be after the event start date.' } as const;
  }
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100000) {
    return { error: 'Capacity must be a whole number between 1 and 100,000.' } as const;
  }
  if (Number.isNaN(rawFee) || rawFee < 0 || rawFee > 1000000) {
    return { error: 'Entry fee must be 0 or a valid positive number.' } as const;
  }

  const rawSchedule = Array.isArray(body.schedule) ? body.schedule : [];
  const schedule: ScheduleItem[] = [];
  for (let i = 0; i < rawSchedule.length; i++) {
    const item = rawSchedule[i] as Record<string, unknown>;
    const sTitle = typeof item?.title === 'string' ? item.title.trim() : '';
    const sDesc = typeof item?.description === 'string' ? item.description.trim() : '';
    const sStart = typeof item?.startTime === 'string' ? item.startTime.trim() : '';
    const sEnd = typeof item?.endTime === 'string' ? item.endTime.trim() : '';
    const sLoc = typeof item?.location === 'string' && item.location.trim() ? item.location.trim() : 'Main Hall';
    if (sTitle && sStart && sEnd) {
      schedule.push({
        title: sTitle.slice(0, 140),
        description: sDesc.slice(0, 500),
        startTime: sStart.slice(0, 20),
        endTime: sEnd.slice(0, 20),
        location: sLoc.slice(0, 100),
        sortOrder: i,
      });
    }
  }

  return {
    data: {
      title,
      description,
      venue,
      eventDate: new Date(eventDate).toISOString(),
      endDate: endDateIso,
      registrationDeadline: new Date(registrationDeadline).toISOString(),
      capacity,
      category,
      eventMode,
      entryFee: Math.round(rawFee * 100) / 100,
      currency,
      tags,
      status,
      imageUrl,
      schedule,
    },
  } as const;
}

app.post('/api/organiser/events', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
  try {
    const validated = validateEventPayload(req.body ?? {});
    if ('error' in validated) {
      res.status(400).json({ error: validated.error });
      return;
    }
    const { data } = validated;

    if (req.supabaseAccessToken) {
      const created = await createEventInSupabase(req.supabaseAccessToken, req.user!, data);
      const event = applySupabaseCountsToEvent(
        created,
        created.schedule?.length || 0,
        { confirmedCount: 0, waitlistCount: 0, checkedInCount: 0 },
        undefined,
      );
      notifyOrganiserUpdate(req.user!.id, { type: 'event_created', eventId: event.id });
      res.status(201).json({ event, storage: 'supabase' });
      return;
    }

    const eventId = generateId();

    runTransaction(() => {
      db.prepare(
        `INSERT INTO events (
           id, organiser_id, title, description, image_url, venue, event_date, end_date,
           registration_deadline, capacity, category, event_mode, entry_fee, currency, tags, is_demo, status
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      ).run(
        eventId,
        req.user!.id,
        data.title,
        data.description,
        data.imageUrl,
        data.venue,
        data.eventDate,
        data.endDate,
        data.registrationDeadline,
        data.capacity,
        data.category,
        data.eventMode,
        data.entryFee,
        data.currency,
        JSON.stringify(data.tags),
        data.status === 'published' ? 'published' : 'draft',
      );

      const insertSched = db.prepare(
        `INSERT INTO event_schedule (id, event_id, title, description, start_time, end_time, location, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      data.schedule.forEach((item, index) => {
        insertSched.run(
          generateId(),
          eventId,
          item.title,
          item.description,
          item.startTime,
          item.endTime,
          item.location || 'Main Hall',
          index,
        );
      });
    });

    const row = db.prepare(`${EVENT_SELECT_BASE} WHERE e.id = ?`).get(eventId) as unknown as EventRow;
    const event = { ...mapEventRow(row), schedule: getScheduleForEvent(eventId) };

    notifyOrganiserUpdate(req.user!.id, { type: 'event_created', eventId });
    res.status(201).json({ event });
  } catch (error) {
    if (error instanceof SupabaseRegistrationError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    console.error('Create event error:', error);
    res.status(500).json({ error: 'Failed to create event.' });
  }
});

app.put('/api/organiser/events/:id', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
  try {
    const eventId = req.params.id;
    const validated = validateEventPayload(req.body ?? {});
    if ('error' in validated) {
      res.status(400).json({ error: validated.error });
      return;
    }
    const { data } = validated;

    if (req.supabaseAccessToken) {
      const existingDemo = db
        .prepare('SELECT COALESCE(is_demo, 0) AS is_demo FROM events WHERE id = ?')
        .get(eventId) as { is_demo: number } | undefined;
      if (existingDemo?.is_demo) {
        res.status(403).json({ error: 'Demo showcase events are read-only. Create your own event to edit it.' });
        return;
      }

      const existingSb = await fetchSingleEventFromSupabase(eventId, req.supabaseAccessToken);
      if (!existingSb || existingSb.organiserId !== req.user!.id) {
        res.status(404).json({ error: 'Event not found or access denied.' });
        return;
      }

      const sbCountsMap = await fetchEventRegistrationCountsFromSupabase(req.supabaseAccessToken);
      const currentConfirmed = sbCountsMap?.get(eventId)?.confirmedCount || 0;
      if (data.capacity < currentConfirmed) {
        res.status(400).json({
          error: `Capacity cannot be reduced below current confirmed registrations (${currentConfirmed}).`,
        });
        return;
      }

      const updated = await updateEventInSupabase(req.supabaseAccessToken, eventId, req.user!, data);
      const refreshedCounts = await fetchEventRegistrationCountsFromSupabase(req.supabaseAccessToken);
      const event = applySupabaseCountsToEvent(
        updated,
        updated.schedule?.length || 0,
        { confirmedCount: 0, waitlistCount: 0, checkedInCount: 0 },
        refreshedCounts?.get(eventId),
      );
      notifyOrganiserUpdate(req.user!.id, { type: 'event_updated', eventId });
      res.json({ event, storage: 'supabase' });
      return;
    }

    const existing = db
      .prepare('SELECT id, organiser_id, COALESCE(is_demo, 0) AS is_demo FROM events WHERE id = ?')
      .get(eventId) as { id: string; organiser_id: string; is_demo: number } | undefined;

    if (existing?.is_demo) {
      res.status(403).json({ error: 'Demo showcase events are read-only. Create your own event to edit it.' });
      return;
    }
    if (!existing || existing.organiser_id !== req.user!.id) {
      res.status(404).json({ error: 'Event not found or access denied.' });
      return;
    }

    const confirmedRow = db
      .prepare(`SELECT COUNT(*) as count FROM registrations WHERE event_id = ? AND status = 'confirmed'`)
      .get(eventId) as { count: number };

    if (data.capacity < confirmedRow.count) {
      res.status(400).json({
        error: `Capacity cannot be reduced below current confirmed registrations (${confirmedRow.count}).`,
      });
      return;
    }

    runTransaction(() => {
      db.prepare(
        `UPDATE events
         SET title = ?, description = ?, image_url = ?, venue = ?, event_date = ?, end_date = ?,
             registration_deadline = ?, capacity = ?, category = ?, event_mode = ?, entry_fee = ?,
             currency = ?, tags = ?, status = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE id = ?`,
      ).run(
        data.title,
        data.description,
        data.imageUrl,
        data.venue,
        data.eventDate,
        data.endDate,
        data.registrationDeadline,
        data.capacity,
        data.category,
        data.eventMode,
        data.entryFee,
        data.currency,
        JSON.stringify(data.tags),
        data.status,
        eventId,
      );

      db.prepare('DELETE FROM event_schedule WHERE event_id = ?').run(eventId);
      const insertSched = db.prepare(
        `INSERT INTO event_schedule (id, event_id, title, description, start_time, end_time, location, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      data.schedule.forEach((item, index) => {
        insertSched.run(
          generateId(),
          eventId,
          item.title,
          item.description,
          item.startTime,
          item.endTime,
          item.location || 'Main Hall',
          index,
        );
      });

      // If capacity increased, automatically promote eligible waitlisted participants!
      const newConfirmed = db
        .prepare(`SELECT COUNT(*) as count FROM registrations WHERE event_id = ? AND status = 'confirmed'`)
        .get(eventId) as { count: number };
      const openSlots = data.capacity - newConfirmed.count;
      if (openSlots > 0) {
        const toPromote = db
          .prepare(
            `SELECT id, participant_id FROM registrations
             WHERE event_id = ? AND status = 'waitlisted'
             ORDER BY waitlist_position ASC, registered_at ASC
             LIMIT ?`,
          )
          .all(eventId, openSlots) as { id: string; participant_id: string }[];

        for (const item of toPromote) {
          db.prepare(
            `UPDATE registrations SET status = 'confirmed', qr_token = ?, waitlist_position = NULL WHERE id = ?`,
          ).run(generateQrToken(), item.id);

          db.prepare(
            `INSERT INTO notifications (id, user_id, event_id, type, title, message)
             VALUES (?, ?, ?, 'waitlist_promoted', ?, ?)`,
          ).run(
            generateId(),
            item.participant_id,
            eventId,
            `Seat Confirmed: ${data.title}`,
            `Additional seats were released by the organiser and your registration is now confirmed. Your QR pass is ready.`,
          );
        }

        const remaining = db
          .prepare(
            `SELECT id FROM registrations WHERE event_id = ? AND status = 'waitlisted' ORDER BY waitlist_position ASC, registered_at ASC`,
          )
          .all(eventId) as { id: string }[];
        const updatePos = db.prepare('UPDATE registrations SET waitlist_position = ? WHERE id = ?');
        remaining.forEach((r, idx) => updatePos.run(idx + 1, r.id));
      }
    });

    const row = db.prepare(`${EVENT_SELECT_BASE} WHERE e.id = ?`).get(eventId) as unknown as EventRow;
    const event = { ...mapEventRow(row), schedule: getScheduleForEvent(eventId) };

    notifyOrganiserUpdate(req.user!.id, { type: 'event_updated', eventId });
    res.json({ event });
  } catch (error) {
    if (error instanceof SupabaseRegistrationError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    console.error('Update event error:', error);
    res.status(500).json({ error: 'Failed to update event.' });
  }
});

app.patch('/api/organiser/events/:id/status', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
  try {
    const eventId = req.params.id;
    const nextStatus = req.body?.status as EventStatus;

    if (!VALID_STATUSES.includes(nextStatus)) {
      res.status(400).json({ error: 'Invalid event status.' });
      return;
    }

    if (req.supabaseAccessToken) {
      const existingDemo = db
        .prepare('SELECT COALESCE(is_demo, 0) AS is_demo FROM events WHERE id = ?')
        .get(eventId) as { is_demo: number } | undefined;
      if (existingDemo?.is_demo) {
        res.status(403).json({ error: 'Demo showcase events are read-only.' });
        return;
      }
      const updated = await updateEventStatusInSupabase(req.supabaseAccessToken, eventId, req.user!.id, nextStatus);
      const sbCountsMap = await fetchEventRegistrationCountsFromSupabase(req.supabaseAccessToken);
      const event = applySupabaseCountsToEvent(
        updated,
        updated.schedule?.length || 0,
        { confirmedCount: 0, waitlistCount: 0, checkedInCount: 0 },
        sbCountsMap?.get(eventId),
      );
      notifyOrganiserUpdate(req.user!.id, { type: 'event_status_changed', eventId, status: nextStatus });
      res.json({ event, storage: 'supabase' });
      return;
    }

    const existing = db
      .prepare('SELECT id, organiser_id, title, status, COALESCE(is_demo, 0) AS is_demo FROM events WHERE id = ?')
      .get(eventId) as { id: string; organiser_id: string; title: string; status: EventStatus; is_demo: number } | undefined;

    if (existing?.is_demo) {
      res.status(403).json({ error: 'Demo showcase events are read-only.' });
      return;
    }
    if (!existing || existing.organiser_id !== req.user!.id) {
      res.status(404).json({ error: 'Event not found or access denied.' });
      return;
    }

    runTransaction(() => {
      db.prepare(
        `UPDATE events SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`,
      ).run(nextStatus, eventId);

      if (nextStatus === 'cancelled' && existing.status !== 'cancelled') {
        const activeRegs = db
          .prepare(`SELECT participant_id FROM registrations WHERE event_id = ? AND status IN ('confirmed', 'waitlisted')`)
          .all(eventId) as { participant_id: string }[];

        const insertNotif = db.prepare(
          `INSERT INTO notifications (id, user_id, event_id, type, title, message)
           VALUES (?, ?, ?, 'event_cancelled', ?, ?)`,
        );
        for (const r of activeRegs) {
          insertNotif.run(
            generateId(),
            r.participant_id,
            eventId,
            `Event Cancelled: ${existing.title}`,
            `The organiser has marked "${existing.title}" as cancelled. Check your announcements feed for details.`,
          );
        }
      }
    });

    const row = db.prepare(`${EVENT_SELECT_BASE} WHERE e.id = ?`).get(eventId) as unknown as EventRow;
    notifyOrganiserUpdate(req.user!.id, { type: 'event_status_changed', eventId, status: nextStatus });
    res.json({ event: { ...mapEventRow(row), schedule: getScheduleForEvent(eventId) } });
  } catch (error) {
    if (error instanceof SupabaseRegistrationError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    console.error('Update status error:', error);
    res.status(500).json({ error: 'Failed to update event status.' });
  }
});

app.delete('/api/organiser/events/:id', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
  try {
    const eventId = req.params.id;

    if (req.supabaseAccessToken) {
      const existingDemo = db
        .prepare('SELECT COALESCE(is_demo, 0) AS is_demo FROM events WHERE id = ?')
        .get(eventId) as { is_demo: number } | undefined;
      if (existingDemo?.is_demo) {
        res.status(403).json({ error: 'Demo showcase events are read-only.' });
        return;
      }
      await deleteDraftEventInSupabase(req.supabaseAccessToken, eventId, req.user!.id);
      notifyOrganiserUpdate(req.user!.id, { type: 'event_deleted', eventId });
      res.json({ ok: true, storage: 'supabase' });
      return;
    }

    const existing = db
      .prepare('SELECT id, organiser_id, status, COALESCE(is_demo, 0) AS is_demo FROM events WHERE id = ?')
      .get(eventId) as { id: string; organiser_id: string; status: EventStatus; is_demo: number } | undefined;

    if (existing?.is_demo) {
      res.status(403).json({ error: 'Demo showcase events are read-only.' });
      return;
    }
    if (!existing || existing.organiser_id !== req.user!.id) {
      res.status(404).json({ error: 'Event not found or access denied.' });
      return;
    }
    if (existing.status !== 'draft') {
      res.status(400).json({ error: 'Only unpublished draft events can be deleted. Cancel published events instead.' });
      return;
    }

    db.prepare('DELETE FROM events WHERE id = ?').run(eventId);
    notifyOrganiserUpdate(req.user!.id, { type: 'event_deleted', eventId });
    res.json({ ok: true });
  } catch (error) {
    if (error instanceof SupabaseRegistrationError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    console.error('Delete event error:', error);
    res.status(500).json({ error: 'Failed to delete draft event.' });
  }
});

app.get('/api/organiser/events/:id/registrations', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
  try {
    const eventId = req.params.id;
    const sbEvent = req.supabaseAccessToken
      ? await fetchSingleEventFromSupabase(eventId, req.supabaseAccessToken)
      : null;

    if (sbEvent) {
      if (sbEvent.organiserId !== req.user!.id) {
        res.status(404).json({ error: 'Event not found or access denied.' });
        return;
      }
      const sbRegs = await fetchEventRegistrationsForOrganiserFromSupabase(req.supabaseAccessToken!, eventId);
      res.json({ registrations: sbRegs, storage: 'supabase' });
      return;
    }

    const event = db
      .prepare('SELECT id, organiser_id, title, COALESCE(is_demo, 0) AS is_demo FROM events WHERE id = ?')
      .get(eventId) as { id: string; organiser_id: string; title: string; is_demo: number } | undefined;

    if (!event || (event.organiser_id !== req.user!.id && !event.is_demo)) {
      res.status(404).json({ error: 'Event not found or access denied.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT
          r.*,
          p.full_name AS participant_name,
          p.email AS participant_email,
          c.certificate_code
         FROM registrations r
         INNER JOIN profiles p ON p.id = r.participant_id
         LEFT JOIN certificates c ON c.registration_id = r.id
         WHERE r.event_id = ?
         ORDER BY
           CASE r.status WHEN 'confirmed' THEN 0 WHEN 'waitlisted' THEN 1 ELSE 2 END,
           r.waitlist_position ASC,
           r.registered_at DESC`,
      )
      .all(eventId) as {
      id: string;
      event_id: string;
      participant_id: string;
      participant_name: string;
      participant_email: string;
      registration_code: string;
      qr_token: string | null;
      status: RegistrationStatus;
      waitlist_position: number | null;
      checked_in: number;
      checked_in_at: string | null;
      registered_at: string;
      certificate_code: string | null;
    }[];

    const merged: RegistrationItem[] = rows.map((r) => ({
      id: r.id,
      eventId: r.event_id,
      participantId: r.participant_id,
      participantName: r.participant_name,
      participantEmail: r.participant_email,
      registrationCode: r.registration_code,
      qrToken: r.qr_token,
      status: r.status,
      waitlistPosition: r.waitlist_position,
      checkedIn: Boolean(r.checked_in),
      checkedInAt: r.checked_in_at,
      registeredAt: r.registered_at,
      certificateCode: r.certificate_code,
    }));

    if (req.supabaseAccessToken) {
      const sbRegs = await fetchEventRegistrationsForOrganiserFromSupabase(req.supabaseAccessToken, eventId);
      const seenKeys = new Set(merged.map((m) => `${m.eventId}:${m.participantId}`));
      for (const r of sbRegs) {
        const key = `${r.eventId}:${r.participantId}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          merged.unshift(r);
        }
      }
    }

    res.json({ registrations: merged });
  } catch (error) {
    console.error('Organiser registrations error:', error);
    res.status(500).json({ error: 'Failed to load registrations.' });
  }
});

// ============================================================================
// Secure QR Validation & Check-In Endpoint (Server-Authoritative)
// ============================================================================

app.post('/api/organiser/events/:id/checkin', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
  try {
    const eventId = req.params.id;
    const rawQr = typeof req.body?.qrToken === 'string' ? req.body.qrToken.trim() : '';
    const manualQuery = typeof req.body?.lookup === 'string' ? req.body.lookup.trim() : '';

    if (!rawQr && !manualQuery) {
      res.status(400).json({ error: 'Please scan a QR pass or enter a registration code / attendee email.' });
      return;
    }

    // Parse QR payload safely if JSON-encoded, otherwise treat as direct token string
    let extractedToken = rawQr;
    if (rawQr.startsWith('{')) {
      try {
        const parsed = JSON.parse(rawQr) as Record<string, unknown>;
        if (typeof parsed.qrToken === 'string') extractedToken = parsed.qrToken.trim();
        else if (typeof parsed.token === 'string') extractedToken = parsed.token.trim();
      } catch {
        // Keep raw string
      }
    }

    // Permanent Supabase PostgreSQL check-in + atomic certificate issuance
    if (req.supabaseAccessToken) {
      const demoRow = db
        .prepare('SELECT COALESCE(is_demo, 0) AS is_demo FROM events WHERE id = ?')
        .get(eventId) as { is_demo: number } | undefined;
      if (demoRow?.is_demo) {
        res.status(403).json({ error: 'Demo showcase events are read-only and cannot be checked in.' });
        return;
      }

      const sbEvent = await fetchSingleEventFromSupabase(eventId, req.supabaseAccessToken);
      if (!sbEvent || sbEvent.organiserId !== req.user!.id) {
        res.status(404).json({ error: 'Event not found or access denied.' });
        return;
      }

      const lookupValue = extractedToken || manualQuery;
      const sbCheckin = await checkinRegistrationInSupabase(req.supabaseAccessToken, eventId, lookupValue);
      if (!sbCheckin) {
        res.status(503).json({
          error:
            'Supabase check-in RPC is not initialized. Run supabase/migrations/005_unified_production_persistence.sql in your Supabase SQL Editor.',
          code: 'MIGRATION_REQUIRED',
        });
        return;
      }

      const codeMap: Record<string, CheckInResult['code']> = {
        valid: 'CHECKED_IN',
        duplicate: 'ALREADY_CHECKED_IN',
        wrong_event: 'WRONG_EVENT',
        not_confirmed: 'NOT_CONFIRMED',
        not_found: 'NOT_FOUND',
        invalid: 'NOT_FOUND',
      };

      const mappedCode = codeMap[sbCheckin.status] || 'NOT_FOUND';
      const result: CheckInResult = {
        success: sbCheckin.status === 'valid',
        code: mappedCode,
        message: sbCheckin.message,
        registration: sbCheckin.registration
          ? {
              id: sbCheckin.registration.id,
              registrationCode: sbCheckin.registration.registrationCode,
              participantName: sbCheckin.registration.participantName || 'Participant',
              participantEmail: sbCheckin.registration.participantEmail || '',
              status: sbCheckin.registration.status,
              checkedIn: sbCheckin.registration.checkedIn,
              checkedInAt: sbCheckin.registration.checkedInAt,
              eventTitle: sbEvent.title,
            }
          : undefined,
      };

      if (result.success) {
        notifyOrganiserUpdate(req.user!.id, {
          type: 'participant_checked_in',
          eventId,
          registration: result.registration,
        });
      }

      res.status(result.success ? 200 : 409).json(result);
      return;
    }

    const event = db
      .prepare('SELECT id, organiser_id, title, status, COALESCE(is_demo, 0) AS is_demo FROM events WHERE id = ?')
      .get(eventId) as { id: string; organiser_id: string; title: string; status: EventStatus; is_demo: number } | undefined;

    if (event?.is_demo) {
      res.status(403).json({ error: 'Demo showcase events are read-only and cannot be checked in.' });
      return;
    }
    if (!event || event.organiser_id !== req.user!.id) {
      res.status(404).json({ error: 'Event not found or access denied.' });
      return;
    }

    const result: CheckInResult = runTransaction(() => {
      type LookupRow = {
        id: string;
        event_id: string;
        participant_id: string;
        registration_code: string;
        qr_token: string | null;
        status: RegistrationStatus;
        checked_in: number;
        checked_in_at: string | null;
        participant_name: string;
        participant_email: string;
        event_title: string;
      };

      let reg: LookupRow | undefined;

      if (extractedToken) {
        // Look up across all events by qr_token OR registration_code so we can explicitly report WRONG_EVENT
        reg = db
          .prepare(
            `SELECT r.*, p.full_name AS participant_name, p.email AS participant_email, e.title AS event_title
             FROM registrations r
             INNER JOIN profiles p ON p.id = r.participant_id
             INNER JOIN events e ON e.id = r.event_id
             WHERE r.qr_token = ? OR UPPER(r.registration_code) = UPPER(?)`,
          )
          .get(extractedToken, extractedToken) as LookupRow | undefined;
      } else {
        // Manual fallback scoped to this event (by registration code or participant email)
        reg = db
          .prepare(
            `SELECT r.*, p.full_name AS participant_name, p.email AS participant_email, e.title AS event_title
             FROM registrations r
             INNER JOIN profiles p ON p.id = r.participant_id
             INNER JOIN events e ON e.id = r.event_id
             WHERE r.event_id = ?
               AND (UPPER(r.registration_code) = UPPER(?) OR LOWER(p.email) = LOWER(?) OR r.qr_token = ?)`,
          )
          .get(eventId, manualQuery, manualQuery, manualQuery) as LookupRow | undefined;
      }

      if (!reg) {
        return {
          success: false,
          code: 'NOT_FOUND',
          message: 'No valid registration found for this pass or lookup query.',
        };
      }

      if (reg.event_id !== eventId) {
        return {
          success: false,
          code: 'WRONG_EVENT',
          message: `Pass belongs to a different event ("${reg.event_title}"), not "${event.title}".`,
          registration: {
            id: reg.id,
            registrationCode: reg.registration_code,
            participantName: reg.participant_name,
            participantEmail: reg.participant_email,
            status: reg.status,
            checkedIn: Boolean(reg.checked_in),
            checkedInAt: reg.checked_in_at,
            eventTitle: reg.event_title,
          },
        };
      }

      if (reg.status !== 'confirmed') {
        return {
          success: false,
          code: 'NOT_CONFIRMED',
          message:
            reg.status === 'waitlisted'
              ? `${reg.participant_name} is currently on the waiting list and does not hold a confirmed seat.`
              : `This registration (${reg.registration_code}) was cancelled and is no longer valid for entry.`,
          registration: {
            id: reg.id,
            registrationCode: reg.registration_code,
            participantName: reg.participant_name,
            participantEmail: reg.participant_email,
            status: reg.status,
            checkedIn: Boolean(reg.checked_in),
            checkedInAt: reg.checked_in_at,
            eventTitle: reg.event_title,
          },
        };
      }

      if (reg.checked_in) {
        return {
          success: false,
          code: 'ALREADY_CHECKED_IN',
          message: `Duplicate scan rejected. ${reg.participant_name} already checked in at ${new Date(reg.checked_in_at || '').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`,
          registration: {
            id: reg.id,
            registrationCode: reg.registration_code,
            participantName: reg.participant_name,
            participantEmail: reg.participant_email,
            status: reg.status,
            checkedIn: true,
            checkedInAt: reg.checked_in_at,
            eventTitle: reg.event_title,
          },
        };
      }

      const checkedInAt = new Date().toISOString();
      db.prepare('UPDATE registrations SET checked_in = 1, checked_in_at = ? WHERE id = ?').run(checkedInAt, reg.id);

      // Automatically issue participation certificate upon verified organiser check-in
      db.prepare(
        `INSERT OR IGNORE INTO certificates (id, registration_id, event_id, participant_id, certificate_code, template, status, issued_by)
         VALUES (?, ?, ?, ?, ?, 'classic', 'active', ?)`,
      ).run(generateId(), reg.id, reg.event_id, reg.participant_id, generateCertificateCode(), req.user!.id);

      return {
        success: true,
        code: 'CHECKED_IN',
        message: `Verified entry for ${reg.participant_name} (${reg.registration_code}).`,
        registration: {
          id: reg.id,
          registrationCode: reg.registration_code,
          participantName: reg.participant_name,
          participantEmail: reg.participant_email,
          status: reg.status,
          checkedIn: true,
          checkedInAt,
          eventTitle: reg.event_title,
        },
      };
    });

    if (result.success) {
      notifyOrganiserUpdate(req.user!.id, {
        type: 'participant_checked_in',
        eventId,
        registration: result.registration,
      });
    }

    res.status(result.success ? 200 : 409).json(result);
  } catch (error) {
    console.error('QR check-in error:', error);
    res.status(500).json({ error: 'Check-in verification failed. Please try again.' });
  }
});

// ============================================================================
// Organiser Announcements
// ============================================================================

app.get('/api/organiser/announcements', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
  try {
    if (req.supabaseAccessToken) {
      const announcements = await fetchOrganiserAnnouncementsFromSupabase(req.supabaseAccessToken, req.user!.id);
      res.json({ announcements, storage: 'supabase' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT a.*, e.title AS event_title, p.full_name AS organiser_name
         FROM announcements a
         INNER JOIN events e ON e.id = a.event_id
         INNER JOIN profiles p ON p.id = a.organiser_id
         WHERE a.organiser_id = ?
         ORDER BY a.created_at DESC`,
      )
      .all(req.user!.id) as {
      id: string;
      event_id: string;
      event_title: string;
      organiser_id: string;
      organiser_name: string;
      title: string;
      message: string;
      priority: AnnouncementPriority;
      created_at: string;
    }[];

    res.json({
      announcements: rows.map((a) => ({
        id: a.id,
        eventId: a.event_id,
        eventTitle: a.event_title,
        organiserId: a.organiser_id,
        organiserName: a.organiser_name,
        title: a.title,
        message: a.message,
        priority: a.priority,
        createdAt: a.created_at,
      })),
    });
  } catch (error) {
    console.error('Organiser announcements error:', error);
    res.status(500).json({ error: 'Failed to load announcements.' });
  }
});

app.post('/api/organiser/events/:id/announcements', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
  try {
    const eventId = req.params.id;
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const priority: AnnouncementPriority = VALID_PRIORITIES.includes(req.body?.priority)
      ? req.body.priority
      : 'info';

    if (!title || title.length < 3 || title.length > 140) {
      res.status(400).json({ error: 'Announcement title must be 3–140 characters.' });
      return;
    }
    if (!message || message.length < 5 || message.length > 2000) {
      res.status(400).json({ error: 'Announcement message must be 5–2000 characters.' });
      return;
    }

    if (req.supabaseAccessToken) {
      const demoRow = db
        .prepare('SELECT COALESCE(is_demo, 0) AS is_demo FROM events WHERE id = ?')
        .get(eventId) as { is_demo: number } | undefined;
      if (demoRow?.is_demo) {
        res.status(403).json({ error: 'Demo showcase events are read-only. Create your own event to publish announcements.' });
        return;
      }

      const sbEvent = await fetchSingleEventFromSupabase(eventId, req.supabaseAccessToken);
      if (!sbEvent || sbEvent.organiserId !== req.user!.id) {
        res.status(404).json({ error: 'Event not found or access denied.' });
        return;
      }

      const announcement = await createAnnouncementInSupabase(req.supabaseAccessToken, {
        eventId: sbEvent.id,
        eventTitle: sbEvent.title,
        organiserId: req.user!.id,
        organiserName: req.user!.fullName,
        title,
        message,
        priority,
      });

      res.status(201).json({ announcement, storage: 'supabase' });
      return;
    }

    const event = db
      .prepare('SELECT id, organiser_id, title, COALESCE(is_demo, 0) AS is_demo FROM events WHERE id = ?')
      .get(eventId) as { id: string; organiser_id: string; title: string; is_demo: number } | undefined;

    if (event?.is_demo) {
      res.status(403).json({ error: 'Demo showcase events are read-only. Create your own event to publish announcements.' });
      return;
    }
    if (!event || event.organiser_id !== req.user!.id) {
      res.status(404).json({ error: 'Event not found or access denied.' });
      return;
    }

    const annId = generateId();
    runTransaction(() => {
      db.prepare(
        `INSERT INTO announcements (id, event_id, organiser_id, title, message, priority)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(annId, eventId, req.user!.id, title, message, priority);

      const recipients = db
        .prepare(`SELECT participant_id FROM registrations WHERE event_id = ? AND status IN ('confirmed', 'waitlisted')`)
        .all(eventId) as { participant_id: string }[];

      const insertNotif = db.prepare(
        `INSERT INTO notifications (id, user_id, event_id, type, title, message)
         VALUES (?, ?, ?, 'announcement', ?, ?)`,
      );
      for (const r of recipients) {
        insertNotif.run(generateId(), r.participant_id, eventId, `${event.title}: ${title}`, message);
      }
    });

    const created = db
      .prepare(
        `SELECT a.*, e.title AS event_title, p.full_name AS organiser_name
         FROM announcements a
         INNER JOIN events e ON e.id = a.event_id
         INNER JOIN profiles p ON p.id = a.organiser_id
         WHERE a.id = ?`,
      )
      .get(annId) as {
      id: string;
      event_id: string;
      event_title: string;
      organiser_id: string;
      organiser_name: string;
      title: string;
      message: string;
      priority: AnnouncementPriority;
      created_at: string;
    };

    res.status(201).json({
      announcement: {
        id: created.id,
        eventId: created.event_id,
        eventTitle: created.event_title,
        organiserId: created.organiser_id,
        organiserName: created.organiser_name,
        title: created.title,
        message: created.message,
        priority: created.priority,
        createdAt: created.created_at,
      },
    });
  } catch (error) {
    if (error instanceof SupabaseRegistrationError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    console.error('Publish announcement error:', error);
    res.status(500).json({ error: 'Failed to publish announcement.' });
  }
});

// ============================================================================
// Live Event Analytics Routes (Real Database Aggregations Only)
// ============================================================================

app.get('/api/organiser/analytics', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
  try {
    const includeDemo = req.query.includeDemo === 'true';

    if (req.supabaseAccessToken) {
      const [sbEvents, sbCountsMap, sbRegs] = await Promise.all([
        fetchOrganiserEventsFromSupabase(req.supabaseAccessToken, req.user!.id),
        fetchEventRegistrationCountsFromSupabase(req.supabaseAccessToken),
        fetchAllOrganiserRegistrationsFromSupabase(req.supabaseAccessToken, req.user!.id),
      ]);

      const events: EventItem[] = sbEvents.map((ev) =>
        applySupabaseCountsToEvent(
          ev,
          ev.schedule?.length || 0,
          { confirmedCount: 0, waitlistCount: 0, checkedInCount: 0 },
          sbCountsMap?.get(ev.id),
        ),
      );

      const trendMap = new Map<string, { confirmed: number; waitlisted: number; total: number }>();
      for (const r of sbRegs) {
        if (r.status !== 'confirmed' && r.status !== 'waitlisted') continue;
        const d = (r.registeredAt || '').slice(0, 10);
        if (!d) continue;
        const bucket = trendMap.get(d) || { confirmed: 0, waitlisted: 0, total: 0 };
        if (r.status === 'confirmed') bucket.confirmed++;
        if (r.status === 'waitlisted') bucket.waitlisted++;
        bucket.total++;
        trendMap.set(d, bucket);
      }

      if (includeDemo) {
        const localBaseCountsMap = sbCountsMap ? getAllNonSupabaseLocalCountsMap() : null;
        const demoRows = db
          .prepare(`${EVENT_SELECT_BASE} WHERE COALESCE(e.is_demo, 0) = 1 ORDER BY e.event_date ASC`)
          .all() as unknown as EventRow[];
        for (const row of demoRows) {
          let mapped = mapEventRow(row);
          if (sbCountsMap && localBaseCountsMap) {
            const localBase = localBaseCountsMap.get(row.id) || { confirmedCount: 0, waitlistCount: 0, checkedInCount: 0 };
            mapped = applySupabaseCountsToEvent(mapped, Number(row.schedule_count || 0), localBase, sbCountsMap.get(row.id));
          }
          events.push(mapped);
        }

        const demoTrends = db
          .prepare(
            `SELECT SUBSTR(r.registered_at, 1, 10) AS reg_date,
                    SUM(CASE WHEN r.status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
                    SUM(CASE WHEN r.status = 'waitlisted' THEN 1 ELSE 0 END) AS waitlisted,
                    COUNT(*) AS total
             FROM registrations r
             INNER JOIN events e ON e.id = r.event_id
             WHERE COALESCE(e.is_demo, 0) = 1 AND r.status IN ('confirmed', 'waitlisted')
             GROUP BY SUBSTR(r.registered_at, 1, 10)`,
          )
          .all() as { reg_date: string; confirmed: number; waitlisted: number; total: number }[];
        for (const t of demoTrends) {
          const bucket = trendMap.get(t.reg_date) || { confirmed: 0, waitlisted: 0, total: 0 };
          bucket.confirmed += Number(t.confirmed);
          bucket.waitlisted += Number(t.waitlisted);
          bucket.total += Number(t.total);
          trendMap.set(t.reg_date, bucket);
        }
      }

      let totalCapacity = 0;
      let confirmedRegistrations = 0;
      let waitlistedRegistrations = 0;
      let checkedInParticipants = 0;
      let publishedEvents = 0;
      let draftEvents = 0;
      let completedEvents = 0;

      for (const ev of events) {
        if (ev.status !== 'cancelled') totalCapacity += ev.capacity;
        confirmedRegistrations += ev.confirmedCount;
        waitlistedRegistrations += ev.waitlistCount;
        checkedInParticipants += ev.checkedInCount;
        if (ev.status === 'published') publishedEvents++;
        if (ev.status === 'draft') draftEvents++;
        if (ev.status === 'completed') completedEvents++;
      }

      const registrationTrends = Array.from(trendMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, b]) => ({ date, ...b }));

      res.json({
        storage: 'supabase',
        analytics: {
          totals: {
            totalEvents: events.length,
            publishedEvents,
            draftEvents,
            completedEvents,
            totalRegistrations: confirmedRegistrations + waitlistedRegistrations,
            confirmedRegistrations,
            waitlistedRegistrations,
            totalCapacity,
            availableSeats: Math.max(0, totalCapacity - confirmedRegistrations),
            checkedInParticipants,
            attendancePercentage:
              confirmedRegistrations > 0 ? Math.round((checkedInParticipants / confirmedRegistrations) * 100) : 0,
          },
          registrationTrends,
          eventComparison: events.map((ev) => ({
            eventId: ev.id,
            title: ev.title,
            status: ev.status,
            capacity: ev.capacity,
            confirmed: ev.confirmedCount,
            waitlisted: ev.waitlistCount,
            checkedIn: ev.checkedInCount,
            attendanceRate: ev.confirmedCount > 0 ? Math.round((ev.checkedInCount / ev.confirmedCount) * 100) : 0,
            healthScore: ev.healthScore!,
          })),
        },
      });
      return;
    }

    const rows = includeDemo
      ? (db
          .prepare(
            `${EVENT_SELECT_BASE}
             WHERE e.organiser_id = ? OR COALESCE(e.is_demo, 0) = 1
             ORDER BY e.event_date ASC`,
          )
          .all(req.user!.id) as unknown as EventRow[])
      : (db
          .prepare(`${EVENT_SELECT_BASE} WHERE e.organiser_id = ? ORDER BY e.event_date ASC`)
          .all(req.user!.id) as unknown as EventRow[]);

    const events = rows.map(mapEventRow);

    let totalCapacity = 0;
    let confirmedRegistrations = 0;
    let waitlistedRegistrations = 0;
    let checkedInParticipants = 0;
    let publishedEvents = 0;
    let draftEvents = 0;
    let completedEvents = 0;

    for (const ev of events) {
      if (ev.status !== 'cancelled') {
        totalCapacity += ev.capacity;
      }
      confirmedRegistrations += ev.confirmedCount;
      waitlistedRegistrations += ev.waitlistCount;
      checkedInParticipants += ev.checkedInCount;
      if (ev.status === 'published') publishedEvents++;
      if (ev.status === 'draft') draftEvents++;
      if (ev.status === 'completed') completedEvents++;
    }

    const totalRegistrations = confirmedRegistrations + waitlistedRegistrations;
    const availableSeats = Math.max(0, totalCapacity - confirmedRegistrations);
    const attendancePercentage =
      confirmedRegistrations > 0 ? Math.round((checkedInParticipants / confirmedRegistrations) * 100) : 0;

    const trendRows = db
      .prepare(
        `SELECT
          SUBSTR(r.registered_at, 1, 10) AS reg_date,
          SUM(CASE WHEN r.status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
          SUM(CASE WHEN r.status = 'waitlisted' THEN 1 ELSE 0 END) AS waitlisted,
          COUNT(*) AS total
         FROM registrations r
         INNER JOIN events e ON e.id = r.event_id
         WHERE (${includeDemo ? 'e.organiser_id = ? OR COALESCE(e.is_demo, 0) = 1' : 'e.organiser_id = ?'})
           AND r.status IN ('confirmed', 'waitlisted')
         GROUP BY SUBSTR(r.registered_at, 1, 10)
         ORDER BY reg_date ASC`,
      )
      .all(req.user!.id) as { reg_date: string; confirmed: number; waitlisted: number; total: number }[];

    res.json({
      analytics: {
        totals: {
          totalEvents: events.length,
          publishedEvents,
          draftEvents,
          completedEvents,
          totalRegistrations,
          confirmedRegistrations,
          waitlistedRegistrations,
          totalCapacity,
          availableSeats,
          checkedInParticipants,
          attendancePercentage,
        },
        registrationTrends: trendRows.map((t) => ({
          date: t.reg_date,
          confirmed: Number(t.confirmed),
          waitlisted: Number(t.waitlisted),
          total: Number(t.total),
        })),
        eventComparison: events.map((ev) => ({
          eventId: ev.id,
          title: ev.title,
          status: ev.status,
          capacity: ev.capacity,
          confirmed: ev.confirmedCount,
          waitlisted: ev.waitlistCount,
          checkedIn: ev.checkedInCount,
          attendanceRate: ev.confirmedCount > 0 ? Math.round((ev.checkedInCount / ev.confirmedCount) * 100) : 0,
          healthScore: ev.healthScore!,
        })),
      },
    });
  } catch (error) {
    console.error('Platform analytics error:', error);
    res.status(500).json({ error: 'Failed to load analytics.' });
  }
});

app.get('/api/organiser/events/:id/analytics', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
  try {
    const eventId = req.params.id;
    const sbEvent = req.supabaseAccessToken
      ? await fetchSingleEventFromSupabase(eventId, req.supabaseAccessToken)
      : null;

    if (sbEvent) {
      if (sbEvent.organiserId !== req.user!.id) {
        res.status(404).json({ error: 'Event not found or access denied.' });
        return;
      }
      const [sbCountsMap, sbRegs] = await Promise.all([
        fetchEventRegistrationCountsFromSupabase(req.supabaseAccessToken),
        fetchEventRegistrationsForOrganiserFromSupabase(req.supabaseAccessToken!, eventId),
      ]);

      const event = applySupabaseCountsToEvent(
        sbEvent,
        sbEvent.schedule?.length || 0,
        { confirmedCount: 0, waitlistCount: 0, checkedInCount: 0 },
        sbCountsMap?.get(eventId),
      );

      let cancelled = 0;
      const trendMap = new Map<string, { confirmed: number; waitlisted: number }>();
      const hourMap = new Map<string, number>();

      for (const r of sbRegs) {
        if (r.status === 'cancelled') {
          cancelled++;
          continue;
        }
        const dateKey = (r.registeredAt || '').slice(0, 10);
        if (dateKey) {
          const b = trendMap.get(dateKey) || { confirmed: 0, waitlisted: 0 };
          if (r.status === 'confirmed') b.confirmed++;
          if (r.status === 'waitlisted') b.waitlisted++;
          trendMap.set(dateKey, b);
        }
        if (r.checkedIn && r.checkedInAt) {
          const hr = `${r.checkedInAt.slice(11, 13)}:00`;
          hourMap.set(hr, (hourMap.get(hr) || 0) + 1);
        }
      }

      res.json({
        storage: 'supabase',
        analytics: {
          event,
          totals: {
            capacity: event.capacity,
            confirmed: event.confirmedCount,
            waitlisted: event.waitlistCount,
            cancelled,
            availableSeats: event.availableSeats,
            checkedIn: event.checkedInCount,
            attendancePercentage:
              event.confirmedCount > 0 ? Math.round((event.checkedInCount / event.confirmedCount) * 100) : 0,
          },
          registrationTrends: Array.from(trendMap.entries())
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([date, b]) => ({ date, confirmed: b.confirmed, waitlisted: b.waitlisted })),
          checkInTimeline: Array.from(hourMap.entries())
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([hour, count]) => ({ hour, count })),
          healthScore: event.healthScore!,
        },
      });
      return;
    }

    const row = db
      .prepare(`${EVENT_SELECT_BASE} WHERE e.id = ? AND (e.organiser_id = ? OR COALESCE(e.is_demo, 0) = 1)`)
      .get(eventId, req.user!.id) as unknown as EventRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Event not found or access denied.' });
      return;
    }

    let event = mapEventRow(row);
    const sbCountsMap = await fetchEventRegistrationCountsFromSupabase(req.supabaseAccessToken);
    if (sbCountsMap) {
      const localBase = getNonSupabaseLocalCounts(eventId);
      event = applySupabaseCountsToEvent(event, Number(row.schedule_count || 0), localBase, sbCountsMap.get(eventId));
    }

    const cancelledRow = db
      .prepare(`SELECT COUNT(*) as count FROM registrations WHERE event_id = ? AND status = 'cancelled'`)
      .get(eventId) as { count: number };

    const trendRows = db
      .prepare(
        `SELECT
          SUBSTR(registered_at, 1, 10) AS reg_date,
          SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
          SUM(CASE WHEN status = 'waitlisted' THEN 1 ELSE 0 END) AS waitlisted
         FROM registrations
         WHERE event_id = ? AND status IN ('confirmed', 'waitlisted')
         GROUP BY SUBSTR(registered_at, 1, 10)
         ORDER BY reg_date ASC`,
      )
      .all(eventId) as { reg_date: string; confirmed: number; waitlisted: number }[];

    const checkInRows = db
      .prepare(
        `SELECT SUBSTR(checked_in_at, 12, 2) || ':00' AS hour_bucket, COUNT(*) AS count
         FROM registrations
         WHERE event_id = ? AND checked_in = 1 AND checked_in_at IS NOT NULL
         GROUP BY hour_bucket
         ORDER BY hour_bucket ASC`,
      )
      .all(eventId) as { hour_bucket: string; count: number }[];

    res.json({
      analytics: {
        event,
        totals: {
          capacity: event.capacity,
          confirmed: event.confirmedCount,
          waitlisted: event.waitlistCount,
          cancelled: cancelledRow.count,
          availableSeats: event.availableSeats,
          checkedIn: event.checkedInCount,
          attendancePercentage:
            event.confirmedCount > 0 ? Math.round((event.checkedInCount / event.confirmedCount) * 100) : 0,
        },
        registrationTrends: trendRows.map((t) => ({
          date: t.reg_date,
          confirmed: Number(t.confirmed),
          waitlisted: Number(t.waitlisted),
        })),
        checkInTimeline: checkInRows.map((c) => ({
          hour: c.hour_bucket,
          count: Number(c.count),
        })),
        healthScore: event.healthScore!,
      },
    });
  } catch (error) {
    console.error('Event analytics error:', error);
    res.status(500).json({ error: 'Failed to load event analytics.' });
  }
});

// Mount Expansion Module Routes (No-show Prediction, Networking, Feedback/Impact,
// Personalised Agenda, Lost & Found, Budget Tracker, Certificate Verification/Issuance)
registerExpansionRoutes(app);

app.get('/api/health', async (req, res) => {
  const diag = getServerSupabaseDiagnostics();
  const base = {
    ok: true,
    status: 'healthy',
    runtime: process.env.VERCEL ? 'vercel' : 'node',
    persistence: diag.configured ? 'supabase_postgresql' : 'local_sqlite_dev',
    supabase: diag,
  };

  if (req.query.check === 'supabase') {
    const connectivity = await checkSupabaseConnectivity();
    res.json({ ...base, connectivity });
    return;
  }

  res.json(base);
});

app.all('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// ============================================================================
// Vite Dev Middleware / Production Static Hosting on Port 3000
// ============================================================================

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.resolve(process.cwd(), 'dist/index.html'));

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`JustEvent server running on http://0.0.0.0:${port}`);
  });
}

if (!process.env.VERCEL) {
  void startServer();
}

export { app };
export default app;
