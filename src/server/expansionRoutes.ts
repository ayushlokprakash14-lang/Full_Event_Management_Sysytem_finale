import type { Express } from 'express';
import { requireAuth, requireRole, type AuthenticatedRequest } from './auth.ts';
import { db, generateCertificateCode, generateId, runTransaction } from './db.ts';
import { notifyOrganiserUpdate } from './realtime.ts';
import {
  fetchSingleEventFromSupabase,
  isUuid,
  verifyCertificateInSupabase,
} from './supabaseStore.ts';
import {
  addBookmarkSupabase,
  addEventExpenseSupabase,
  blockNetworkingUserSupabase,
  createLostFoundSupabase,
  createNetworkingConnectionSupabase,
  deleteBookmarkSupabase,
  deleteEventExpenseSupabase,
  discoverNetworkingPeersSupabase,
  fetchAllPublicEventsMapSupabase,
  fetchOrganiserImpactDataSupabase,
  fetchSupabaseNoShowStats,
  getBookmarksSupabase,
  getEventBudgetSupabase,
  getNetworkingBlocksSupabase,
  getNetworkingConnectionsSupabase,
  getNetworkingProfileSupabase,
  getParticipantFeedbackSupabase,
  isSupabaseError,
  issueOrganiserCertificateSupabase,
  listLostFoundSupabase,
  listOrganiserCertificatesSupabase,
  moderateLostFoundSupabase,
  reportNetworkingUserSupabase,
  revokeOrganiserCertificateSupabase,
  submitEventFeedbackSupabase,
  unblockNetworkingUserSupabase,
  updateBookmarkReminderSupabase,
  updateEventCertificateTemplateSupabase,
  updateNetworkingConnectionSupabase,
  upsertEventBudgetSupabase,
  upsertNetworkingProfileSupabase,
  verifySupabaseEventOwnership,
} from './supabaseExpansionStore.ts';
import type {
  AgendaBookmark,
  CertificateStatus,
  CertificateTemplate,
  CertificateVerificationResult,
  EventBudgetSummary,
  EventStatus,
  ImpactReport,
  LostFoundStatus,
  LostFoundType,
  NetworkingVisibility,
  NoShowPrediction,
  NoShowPredictionFactor,
} from '../types.ts';

const VALID_VISIBILITIES: NetworkingVisibility[] = ['event_attendees', 'all_participants', 'hidden'];
const VALID_LOST_FOUND_STATUSES: LostFoundStatus[] = ['pending', 'approved', 'matched', 'returned', 'rejected'];
const VALID_TEMPLATES: CertificateTemplate[] = ['classic', 'modern', 'minimal'];
const VALID_CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'SGD', 'AUD', 'CAD'];
const VALID_EXPENSE_CATEGORIES = [
  'Venue',
  'Catering',
  'Audio/Visual',
  'Marketing',
  'Speakers',
  'Security',
  'Swag & Materials',
  'Operations',
  'Other',
];

function sanitizePhotoUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Allow safe uploaded raster images (PNG/JPEG/WEBP) up to ~750KB base64 payload
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    if (trimmed.length <= 1_000_000) return trimmed;
    return null;
  }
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

function parseTimeToMinutes(hhmm: string): number {
  const parts = hhmm.split(':');
  const h = Number(parts[0] || 0);
  const m = Number(parts[1] || 0);
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

function sessionsOverlap(
  a: { eventDate: string; startTime: string; endTime: string },
  b: { eventDate: string; startTime: string; endTime: string },
): boolean {
  const dayA = a.eventDate.slice(0, 10);
  const dayB = b.eventDate.slice(0, 10);
  if (dayA !== dayB) return false;
  const startA = parseTimeToMinutes(a.startTime);
  const endA = parseTimeToMinutes(a.endTime);
  const startB = parseTimeToMinutes(b.startTime);
  const endB = parseTimeToMinutes(b.endTime);
  if (endA <= startA || endB <= startB) return false;
  return startA < endB && startB < endA;
}

function verifyEventOwnership(
  eventId: string,
  organiserId: string,
  options?: { allowReadOnlyDemo?: boolean },
) {
  const row = db
    .prepare(
      'SELECT id, organiser_id, title, venue, event_date, capacity, category, status, COALESCE(is_demo, 0) AS is_demo FROM events WHERE id = ?',
    )
    .get(eventId) as
    | {
        id: string;
        organiser_id: string;
        title: string;
        venue: string;
        event_date: string;
        capacity: number;
        category: string;
        status: EventStatus;
        is_demo: number;
      }
    | undefined;
  if (!row) return null;
  if (row.organiser_id === organiserId) return row;
  if (options?.allowReadOnlyDemo && Boolean(row.is_demo)) return row;
  return null;
}

export function registerExpansionRoutes(app: Express): void {
  // ==========================================================================
  // 1. NO-SHOW PREDICTION (Organiser-only, transparent real-data + rule fallback)
  // ==========================================================================
  app.get(
    '/api/organiser/events/:id/noshow-prediction',
    requireAuth,
    requireRole('organiser'),
    async (req: AuthenticatedRequest, res) => {
      try {
        let event = verifyEventOwnership(req.params.id, req.user!.id, { allowReadOnlyDemo: true });
        let isSupabaseEvent = false;
        if (!event && req.supabaseAccessToken && isUuid(req.params.id)) {
          const supaEv = await verifySupabaseEventOwnership(req.supabaseAccessToken, req.params.id, req.user!.id);
          if (supaEv) {
            isSupabaseEvent = true;
            event = {
              id: supaEv.id,
              organiser_id: supaEv.organiserId,
              title: supaEv.title,
              venue: supaEv.venue,
              event_date: supaEv.eventDate,
              capacity: supaEv.capacity,
              category: supaEv.category,
              status: supaEv.status,
              is_demo: 0,
            };
          }
        }
        if (!event) {
          res.status(404).json({ error: 'Event not found or access denied.' });
          return;
        }

        let confirmed = 0;
        let waitlisted = 0;
        let checkedIn = 0;
        let cancelled = 0;
        let usableHistory: { confirmed: number; checked_in: number }[] = [];

        if (isSupabaseEvent && req.supabaseAccessToken) {
          const stats = await fetchSupabaseNoShowStats(req.supabaseAccessToken, event.id, req.user!.id);
          confirmed = stats.confirmed;
          waitlisted = stats.waitlisted;
          checkedIn = stats.checkedIn;
          cancelled = stats.cancelled;
          usableHistory = stats.usableHistory;
        } else {
          const regStats = db
            .prepare(
              `SELECT
                SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
                SUM(CASE WHEN status = 'waitlisted' THEN 1 ELSE 0 END) AS waitlisted,
                SUM(CASE WHEN status = 'confirmed' AND checked_in = 1 THEN 1 ELSE 0 END) AS checked_in,
                SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled
               FROM registrations
               WHERE event_id = ?`,
            )
            .get(event.id) as {
            confirmed: number | null;
            waitlisted: number | null;
            checked_in: number | null;
            cancelled: number | null;
          };

          confirmed = Number(regStats.confirmed || 0);
          waitlisted = Number(regStats.waitlisted || 0);
          checkedIn = Number(regStats.checked_in || 0);
          cancelled = Number(regStats.cancelled || 0);

          const historicalRows = db
            .prepare(
              `SELECT
                e.id,
                (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'confirmed') AS confirmed,
                (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'confirmed' AND r.checked_in = 1) AS checked_in
               FROM events e
               WHERE e.organiser_id = ?
                 AND e.id <> ?
                 AND (e.status = 'completed' OR e.event_date < strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`,
            )
            .all(event.organiser_id, event.id) as { id: string; confirmed: number; checked_in: number }[];

          usableHistory = historicalRows.filter((h) => Number(h.confirmed) > 0);
        }

        const historicalEventsUsed = usableHistory.length;

        const factors: NoShowPredictionFactor[] = [];
        let baseRate = 72; // Transparent baseline for general events when historical data is insufficient

        const categoryBaselines: Record<string, number> = {
          Technology: 76,
          'College & University': 81,
          'Education & Career': 74,
          'Sports & Fitness': 84,
          'Cultural & Entertainment': 83,
          'Business & Entrepreneurship': 77,
          'Social & Community': 71,
          Workshop: 78,
          Conference: 74,
          Design: 76,
          Business: 75,
          Community: 66,
          Music: 82,
        };

        const dataMode: 'historical_hybrid' | 'rule_based' =
          historicalEventsUsed >= 1 ? 'historical_hybrid' : 'rule_based';

        if (historicalEventsUsed >= 1) {
          const histConfirmed = usableHistory.reduce((acc, h) => acc + Number(h.confirmed), 0);
          const histCheckedIn = usableHistory.reduce((acc, h) => acc + Number(h.checked_in), 0);
          const histRate = Math.round((histCheckedIn / histConfirmed) * 100);
          // Blend historical rate with category prior when sample size is small
          const weight = Math.min(0.85, 0.45 + historicalEventsUsed * 0.15);
          const prior = categoryBaselines[event.category] ?? 72;
          baseRate = Math.round(histRate * weight + prior * (1 - weight));
          factors.push({
            label: 'Historical Attendance Baseline',
            impact: histRate >= 70 ? 'positive' : histRate >= 50 ? 'neutral' : 'risk',
            value: `${histRate}% across ${historicalEventsUsed} past event${historicalEventsUsed === 1 ? '' : 's'}`,
            explanation: `Weighted at ${Math.round(weight * 100)}% against prior completed events (${histCheckedIn}/${histConfirmed} checked in).`,
          });
        } else {
          baseRate = categoryBaselines[event.category] ?? 72;
          factors.push({
            label: 'Rule-Based Category Prior',
            impact: 'neutral',
            value: `${baseRate}% baseline (${event.category})`,
            explanation: 'Insufficient past completed events for this organiser; using transparent category attendance baseline.',
          });
        }

        // Factor 2: Seat demand & waitlist scarcity
        const fillRatio = event.capacity > 0 ? confirmed / event.capacity : 0;
        let adjustment = 0;
        if (waitlisted > 0) {
          adjustment += 7;
          factors.push({
            label: 'Waitlist Demand Signal',
            impact: 'positive',
            value: `+7% (${waitlisted} waitlisted)`,
            explanation: 'High-demand events with active waitlists typically see stronger registrant commitment.',
          });
        } else if (fillRatio >= 0.75) {
          adjustment += 4;
          factors.push({
            label: 'High Capacity Fill',
            impact: 'positive',
            value: `+4% (${Math.round(fillRatio * 100)}% full)`,
            explanation: 'Strong fill rate correlates with higher attendee follow-through.',
          });
        } else if (confirmed > 0 && fillRatio < 0.25) {
          adjustment -= 4;
          factors.push({
            label: 'Early Registration Volume',
            impact: 'risk',
            value: `-4% (${Math.round(fillRatio * 100)}% full)`,
            explanation: 'Lower current utilization increases uncertainty around final show-up ratio.',
          });
        }

        // Factor 3: Cancellation churn ratio
        const totalEverBooked = confirmed + cancelled;
        if (totalEverBooked >= 3) {
          const cancelRate = Math.round((cancelled / totalEverBooked) * 100);
          if (cancelRate >= 25) {
            adjustment -= 8;
            factors.push({
              label: 'Elevated Cancellation Churn',
              impact: 'risk',
              value: `-8% (${cancelRate}% cancelled)`,
              explanation: 'Higher pre-event cancellation rates signal elevated no-show risk among remaining bookings.',
            });
          } else {
            adjustment += 2;
            factors.push({
              label: 'Low Cancellation Churn',
              impact: 'positive',
              value: `+2% (${cancelRate}% cancelled)`,
              explanation: 'Stable confirmed roster with minimal drops.',
            });
          }
        }

        // Factor 4: Lead time to event start
        const daysUntil = Math.round((new Date(event.event_date).getTime() - Date.now()) / (24 * 60 * 60 * 1000));
        if (daysUntil > 21) {
          adjustment -= 5;
          factors.push({
            label: 'Long Time Horizon',
            impact: 'risk',
            value: `-5% (${daysUntil} days away)`,
            explanation: 'Events more than 3 weeks out carry higher schedule-change risk before reminder cycles.',
          });
        } else if (daysUntil >= 0 && daysUntil <= 3) {
          adjustment += 4;
          factors.push({
            label: 'Imminent Event Window',
            impact: 'positive',
            value: `+4% (${daysUntil} day${daysUntil === 1 ? '' : 's'} away)`,
            explanation: 'Proximity to start date reduces unexpected drop-off.',
          });
        }

        // Factor 5: Live check-in floor if check-ins already started
        let estimatedRate = Math.max(15, Math.min(98, baseRate + adjustment));
        if (confirmed > 0 && checkedIn > 0) {
          const actualSoFar = Math.round((checkedIn / confirmed) * 100);
          if (event.status === 'completed') {
            estimatedRate = actualSoFar;
          } else {
            estimatedRate = Math.max(actualSoFar, Math.min(99, Math.round(estimatedRate * 0.6 + actualSoFar * 0.4)));
          }
          factors.push({
            label: 'Live Check-In Progress',
            impact: 'positive',
            value: `${checkedIn}/${confirmed} checked in (${actualSoFar}%)`,
            explanation: 'Verified QR scans establish a hard lower bound on actual turnout.',
          });
        }

        const predictedAttendees = confirmed > 0 ? Math.max(checkedIn, Math.round((confirmed * estimatedRate) / 100)) : 0;
        const predictedNoShows = Math.max(0, confirmed - predictedAttendees);

        const confidence: 'Low' | 'Medium' | 'High' =
          historicalEventsUsed >= 3 && confirmed >= 10
            ? 'High'
            : historicalEventsUsed >= 1 || confirmed >= 5
              ? 'Medium'
              : 'Low';

        const prediction: NoShowPrediction = {
          eventId: event.id,
          eventTitle: event.title,
          confirmedRegistrations: confirmed,
          checkedInCount: checkedIn,
          estimatedAttendanceRate: confirmed > 0 ? estimatedRate : 0,
          estimatedNoShowRate: confirmed > 0 ? Math.max(0, 100 - estimatedRate) : 0,
          predictedAttendees,
          predictedNoShows,
          confidence,
          dataMode,
          historicalEventsUsed,
          factors,
          disclaimer:
            'This projection is a probabilistic estimate derived from registration signals and historical attendance data. It is intended for staffing and catering planning and is not a guaranteed attendance outcome.',
        };

        res.json({ prediction });
      } catch (error) {
        console.error('No-show prediction error:', error);
        res.status(500).json({ error: 'Unable to calculate no-show prediction.' });
      }
    },
  );

  // ==========================================================================
  // 2. ATTENDEE NETWORKING (Opt-in, interest discovery, privacy, block/report)
  // ==========================================================================
  app.get('/api/networking/profile', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.supabaseAccessToken) {
        const profile = await getNetworkingProfileSupabase(
          req.supabaseAccessToken,
          req.user!.id,
          req.user!.fullName,
        );
        res.json({ profile });
        return;
      }

      const row = db
        .prepare('SELECT * FROM networking_profiles WHERE user_id = ?')
        .get(req.user!.id) as
        | {
            user_id: string;
            opted_in: number;
            visibility: NetworkingVisibility;
            headline: string;
            bio: string;
            interests: string;
            company: string;
            role_title: string;
            updated_at: string;
          }
        | undefined;

      let parsedInterests: string[] = [];
      if (row?.interests) {
        try {
          const arr = JSON.parse(row.interests);
          if (Array.isArray(arr)) parsedInterests = arr.filter((x) => typeof x === 'string');
        } catch {
          parsedInterests = [];
        }
      }

      res.json({
        profile: {
          userId: req.user!.id,
          fullName: req.user!.fullName,
          optedIn: row ? Boolean(row.opted_in) : false,
          visibility: row?.visibility || 'event_attendees',
          headline: row?.headline || '',
          bio: row?.bio || '',
          interests: parsedInterests,
          company: row?.company || '',
          roleTitle: row?.role_title || '',
          updatedAt: row?.updated_at || new Date().toISOString(),
        },
      });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Get networking profile error:', error);
      res.status(500).json({ error: 'Failed to load networking profile.' });
    }
  });

  app.put('/api/networking/profile', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const optedIn = Boolean(req.body?.optedIn);
      const visibility: NetworkingVisibility = VALID_VISIBILITIES.includes(req.body?.visibility)
        ? req.body.visibility
        : 'event_attendees';
      const headline = typeof req.body?.headline === 'string' ? req.body.headline.trim().slice(0, 120) : '';
      const bio = typeof req.body?.bio === 'string' ? req.body.bio.trim().slice(0, 400) : '';
      const company = typeof req.body?.company === 'string' ? req.body.company.trim().slice(0, 80) : '';
      const roleTitle = typeof req.body?.roleTitle === 'string' ? req.body.roleTitle.trim().slice(0, 80) : '';

      const rawInterests = Array.isArray(req.body?.interests) ? req.body.interests : [];
      const interests: string[] = Array.from(
        new Set<string>(
          rawInterests
            .filter((x: unknown): x is string => typeof x === 'string')
            .map((s: string) => s.trim().slice(0, 32))
            .filter(Boolean),
        ),
      ).slice(0, 12);

      if (req.supabaseAccessToken) {
        const profile = await upsertNetworkingProfileSupabase(req.supabaseAccessToken, {
          userId: req.user!.id,
          fullName: req.user!.fullName,
          optedIn,
          visibility,
          headline,
          bio,
          interests,
          company,
          roleTitle,
        });
        res.json({ profile });
        return;
      }

      db.prepare(
        `INSERT INTO networking_profiles (user_id, opted_in, visibility, headline, bio, interests, company, role_title, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
         ON CONFLICT(user_id) DO UPDATE SET
           opted_in = excluded.opted_in,
           visibility = excluded.visibility,
           headline = excluded.headline,
           bio = excluded.bio,
           interests = excluded.interests,
           company = excluded.company,
           role_title = excluded.role_title,
           updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`,
      ).run(req.user!.id, optedIn ? 1 : 0, visibility, headline, bio, JSON.stringify(interests), company, roleTitle);

      res.json({
        profile: {
          userId: req.user!.id,
          fullName: req.user!.fullName,
          optedIn,
          visibility,
          headline,
          bio,
          interests,
          company,
          roleTitle,
          updatedAt: new Date().toISOString(),
        },
      });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Update networking profile error:', error);
      res.status(500).json({ error: 'Failed to update networking settings.' });
    }
  });

  app.get('/api/networking/discover', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      const interestFilter = typeof req.query.interest === 'string' ? req.query.interest.trim().toLowerCase() : '';
      const searchFilter = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const eventFilter = typeof req.query.eventId === 'string' ? req.query.eventId.trim() : '';

      if (req.supabaseAccessToken) {
        const supaEvents = await fetchAllPublicEventsMapSupabase(req.supabaseAccessToken);
        const lookupTitle = (id: string) => {
          const fromSupa = supaEvents.get(id)?.title;
          if (fromSupa) return fromSupa;
          const row = db.prepare('SELECT title FROM events WHERE id = ?').get(id) as { title: string } | undefined;
          return row?.title;
        };
        const result = await discoverNetworkingPeersSupabase(
          req.supabaseAccessToken,
          userId,
          { interest: interestFilter, search: searchFilter, eventId: eventFilter },
          lookupTitle,
        );
        res.json(result);
        return;
      }

      // Require caller to have opted in before browsing peers
      const myProfile = db
        .prepare('SELECT opted_in, visibility FROM networking_profiles WHERE user_id = ?')
        .get(userId) as { opted_in: number; visibility: NetworkingVisibility } | undefined;

      if (!myProfile || !myProfile.opted_in) {
        res.json({ peers: [], optedIn: false });
        return;
      }

      // Events the caller is actively registered/waitlisted for
      const myEvents = db
        .prepare(
          `SELECT r.event_id, e.title
           FROM registrations r
           INNER JOIN events e ON e.id = r.event_id
           WHERE r.participant_id = ? AND r.status IN ('confirmed', 'waitlisted')`,
        )
        .all(userId) as { event_id: string; title: string }[];
      const myEventMap = new Map(myEvents.map((e) => [e.event_id, e.title]));

      // Exclude users blocked in either direction
      const rows = db
        .prepare(
          `SELECT np.user_id, p.full_name, COALESCE(p.is_demo, 0) AS is_demo,
                  np.visibility, np.headline, np.bio, np.interests, np.company, np.role_title
           FROM networking_profiles np
           INNER JOIN profiles p ON p.id = np.user_id
           WHERE np.user_id <> ?
             AND np.opted_in = 1
             AND np.visibility <> 'hidden'
             AND NOT EXISTS (
               SELECT 1 FROM networking_blocks b
               WHERE (b.blocker_id = ? AND b.blocked_id = np.user_id)
                  OR (b.blocker_id = np.user_id AND b.blocked_id = ?)
             )
           ORDER BY np.updated_at DESC`,
        )
        .all(userId, userId, userId) as {
        user_id: string;
        full_name: string;
        is_demo: number;
        visibility: NetworkingVisibility;
        headline: string;
        bio: string;
        interests: string;
        company: string;
        role_title: string;
      }[];

      const connections = db
        .prepare('SELECT id, requester_id, recipient_id, status FROM networking_connections WHERE requester_id = ? OR recipient_id = ?')
        .all(userId, userId) as { id: string; requester_id: string; recipient_id: string; status: string }[];

      const connMap = new Map<string, { id: string; status: 'pending_sent' | 'pending_received' | 'accepted' | 'declined' }>();
      for (const c of connections) {
        const otherId = c.requester_id === userId ? c.recipient_id : c.requester_id;
        if (c.status === 'accepted') connMap.set(otherId, { id: c.id, status: 'accepted' });
        else if (c.status === 'declined') connMap.set(otherId, { id: c.id, status: 'declined' });
        else connMap.set(otherId, { id: c.id, status: c.requester_id === userId ? 'pending_sent' : 'pending_received' });
      }

      const peerEventsStmt = db.prepare(
        `SELECT event_id FROM registrations WHERE participant_id = ? AND status IN ('confirmed', 'waitlisted')`,
      );

      const peers = [];
      for (const r of rows) {
        const peerEvents = peerEventsStmt.all(r.user_id) as { event_id: string }[];
        const sharedEvents = peerEvents
          .filter((pe) => myEventMap.has(pe.event_id))
          .map((pe) => ({ id: pe.event_id, title: myEventMap.get(pe.event_id)! }));

        // Enforce visibility privacy boundary strictly on server
        if (r.visibility === 'event_attendees' && sharedEvents.length === 0) {
          continue;
        }
        if (eventFilter && !sharedEvents.some((se) => se.id === eventFilter)) {
          continue;
        }

        let interests: string[] = [];
        try {
          const parsed = JSON.parse(r.interests);
          if (Array.isArray(parsed)) interests = parsed.filter((x) => typeof x === 'string');
        } catch {
          interests = [];
        }

        if (interestFilter && !interests.some((i) => i.toLowerCase().includes(interestFilter))) {
          continue;
        }
        if (searchFilter) {
          const hay = `${r.full_name} ${r.headline} ${r.company} ${r.role_title} ${interests.join(' ')}`.toLowerCase();
          if (!hay.includes(searchFilter)) continue;
        }

        const conn = connMap.get(r.user_id);
        // Never expose email or private contact info!
        peers.push({
          userId: r.user_id,
          fullName: r.full_name,
          headline: r.headline,
          bio: r.bio,
          interests,
          company: r.company,
          roleTitle: r.role_title,
          isDemo: Boolean(r.is_demo),
          sharedEvents,
          connectionStatus: conn?.status || 'none',
          connectionId: conn?.id,
        });
      }

      res.json({ peers, optedIn: true });
    } catch (error) {
      console.error('Networking discover error:', error);
      res.status(500).json({ error: 'Failed to load attendee directory.' });
    }
  });

  app.get('/api/networking/connections', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      if (req.supabaseAccessToken) {
        const supaEvents = await fetchAllPublicEventsMapSupabase(req.supabaseAccessToken);
        const connections = await getNetworkingConnectionsSupabase(req.supabaseAccessToken, userId, (id) => {
          const fromSupa = supaEvents.get(id)?.title;
          if (fromSupa) return fromSupa;
          const row = db.prepare('SELECT title FROM events WHERE id = ?').get(id) as { title: string } | undefined;
          return row?.title;
        });
        res.json({ connections });
        return;
      }

      const rows = db
        .prepare(
          `SELECT
            c.*,
            reqP.full_name AS req_name,
            COALESCE(reqNp.headline, '') AS req_headline,
            recP.full_name AS rec_name,
            COALESCE(recNp.headline, '') AS rec_headline,
            e.title AS event_title
           FROM networking_connections c
           INNER JOIN profiles reqP ON reqP.id = c.requester_id
           INNER JOIN profiles recP ON recP.id = c.recipient_id
           LEFT JOIN networking_profiles reqNp ON reqNp.user_id = c.requester_id
           LEFT JOIN networking_profiles recNp ON recNp.user_id = c.recipient_id
           LEFT JOIN events e ON e.id = c.event_id
           WHERE (c.requester_id = ? OR c.recipient_id = ?)
             AND NOT EXISTS (
               SELECT 1 FROM networking_blocks b
               WHERE (b.blocker_id = ? AND (b.blocked_id = c.requester_id OR b.blocked_id = c.recipient_id))
                  OR ((b.blocker_id = c.requester_id OR b.blocker_id = c.recipient_id) AND b.blocked_id = ?)
             )
           ORDER BY c.created_at DESC`,
        )
        .all(userId, userId, userId, userId) as {
        id: string;
        requester_id: string;
        recipient_id: string;
        event_id: string | null;
        event_title: string | null;
        message: string;
        status: 'pending' | 'accepted' | 'declined';
        created_at: string;
        req_name: string;
        req_headline: string;
        rec_name: string;
        rec_headline: string;
      }[];

      res.json({
        connections: rows.map((c) => {
          const sent = c.requester_id === userId;
          return {
            id: c.id,
            requesterId: c.requester_id,
            recipientId: c.recipient_id,
            otherUserId: sent ? c.recipient_id : c.requester_id,
            otherUserName: sent ? c.rec_name : c.req_name,
            otherUserHeadline: sent ? c.rec_headline : c.req_headline,
            eventId: c.event_id,
            eventTitle: c.event_title,
            message: c.message,
            status: c.status,
            direction: sent ? 'sent' : 'received',
            createdAt: c.created_at,
          };
        }),
      });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Networking connections error:', error);
      res.status(500).json({ error: 'Failed to load connections.' });
    }
  });

  app.post('/api/networking/connect', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      const recipientId = typeof req.body?.recipientId === 'string' ? req.body.recipientId.trim() : '';
      const eventId = typeof req.body?.eventId === 'string' && req.body.eventId.trim() ? req.body.eventId.trim() : null;
      const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 300) : '';

      if (!recipientId || recipientId === userId) {
        res.status(400).json({ error: 'Invalid recipient.' });
        return;
      }

      if (req.supabaseAccessToken) {
        const result = await createNetworkingConnectionSupabase(req.supabaseAccessToken, {
          requesterId: userId,
          requesterName: req.user!.fullName,
          recipientId,
          eventId,
          message,
        });
        res.status(201).json(result);
        return;
      }

      const blocked = db
        .prepare(
          `SELECT id FROM networking_blocks
           WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`,
        )
        .get(userId, recipientId, recipientId, userId);
      if (blocked) {
        res.status(403).json({ error: 'Cannot connect with this user.' });
        return;
      }

      const target = db
        .prepare('SELECT opted_in, visibility FROM networking_profiles WHERE user_id = ?')
        .get(recipientId) as { opted_in: number; visibility: NetworkingVisibility } | undefined;
      if (!target || !target.opted_in || target.visibility === 'hidden') {
        res.status(404).json({ error: 'Attendee is not currently accepting networking requests.' });
        return;
      }

      const existing = db
        .prepare(
          `SELECT id FROM networking_connections
           WHERE (requester_id = ? AND recipient_id = ?) OR (requester_id = ? AND recipient_id = ?)`,
        )
        .get(userId, recipientId, recipientId, userId);
      if (existing) {
        res.status(409).json({ error: 'A connection request already exists between you and this attendee.' });
        return;
      }

      const id = generateId();
      db.prepare(
        `INSERT INTO networking_connections (id, requester_id, recipient_id, event_id, message, status)
         VALUES (?, ?, ?, ?, ?, 'pending')`,
      ).run(id, userId, recipientId, eventId, message);

      db.prepare(
        `INSERT INTO notifications (id, user_id, event_id, type, title, message)
         VALUES (?, ?, ?, 'networking_request', ?, ?)`,
      ).run(
        generateId(),
        recipientId,
        eventId,
        `Networking intro from ${req.user!.fullName}`,
        message || `${req.user!.fullName} would like to connect through JustEvent Networking.`,
      );

      res.status(201).json({ id, status: 'pending' });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Networking connect error:', error);
      res.status(500).json({ error: 'Failed to send networking request.' });
    }
  });

  app.patch('/api/networking/connections/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const nextStatus = req.body?.status === 'accepted' ? 'accepted' : req.body?.status === 'declined' ? 'declined' : null;
      if (!nextStatus) {
        res.status(400).json({ error: 'Status must be accepted or declined.' });
        return;
      }

      if (req.supabaseAccessToken) {
        const result = await updateNetworkingConnectionSupabase(
          req.supabaseAccessToken,
          req.params.id,
          req.user!.id,
          nextStatus,
        );
        res.json(result);
        return;
      }

      const conn = db
        .prepare('SELECT id, recipient_id FROM networking_connections WHERE id = ?')
        .get(req.params.id) as { id: string; recipient_id: string } | undefined;

      if (!conn || conn.recipient_id !== req.user!.id) {
        res.status(404).json({ error: 'Connection request not found.' });
        return;
      }

      db.prepare('UPDATE networking_connections SET status = ? WHERE id = ?').run(nextStatus, conn.id);
      res.json({ ok: true, status: nextStatus });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Update connection error:', error);
      res.status(500).json({ error: 'Failed to update connection.' });
    }
  });

  app.get('/api/networking/blocks', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.supabaseAccessToken) {
        const blocked = await getNetworkingBlocksSupabase(req.supabaseAccessToken, req.user!.id);
        res.json({ blocked });
        return;
      }

      const rows = db
        .prepare(
          `SELECT b.blocked_id AS user_id, p.full_name, b.created_at
           FROM networking_blocks b
           INNER JOIN profiles p ON p.id = b.blocked_id
           WHERE b.blocker_id = ?
           ORDER BY b.created_at DESC`,
        )
        .all(req.user!.id) as { user_id: string; full_name: string; created_at: string }[];
      res.json({
        blocked: rows.map((r) => ({ userId: r.user_id, fullName: r.full_name, createdAt: r.created_at })),
      });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Get blocks error:', error);
      res.status(500).json({ error: 'Failed to load blocked users.' });
    }
  });

  app.post('/api/networking/block', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const targetId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
      if (!targetId || targetId === req.user!.id) {
        res.status(400).json({ error: 'Invalid user to block.' });
        return;
      }
      if (req.supabaseAccessToken) {
        await blockNetworkingUserSupabase(req.supabaseAccessToken, req.user!.id, targetId);
        res.status(201).json({ ok: true });
        return;
      }
      runTransaction(() => {
        db.prepare(
          `INSERT OR IGNORE INTO networking_blocks (id, blocker_id, blocked_id) VALUES (?, ?, ?)`,
        ).run(generateId(), req.user!.id, targetId);
        db.prepare(
          `DELETE FROM networking_connections
           WHERE (requester_id = ? AND recipient_id = ?) OR (requester_id = ? AND recipient_id = ?)`,
        ).run(req.user!.id, targetId, targetId, req.user!.id);
      });
      res.status(201).json({ ok: true });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Block user error:', error);
      res.status(500).json({ error: 'Failed to block user.' });
    }
  });

  app.delete('/api/networking/block/:userId', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.supabaseAccessToken) {
        await unblockNetworkingUserSupabase(req.supabaseAccessToken, req.user!.id, req.params.userId);
        res.json({ ok: true });
        return;
      }
      db.prepare('DELETE FROM networking_blocks WHERE blocker_id = ? AND blocked_id = ?').run(
        req.user!.id,
        req.params.userId,
      );
      res.json({ ok: true });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Unblock user error:', error);
      res.status(500).json({ error: 'Failed to unblock user.' });
    }
  });

  app.post('/api/networking/report', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const targetId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 120) : '';
      const details = typeof req.body?.details === 'string' ? req.body.details.trim().slice(0, 800) : '';
      const alsoBlock = Boolean(req.body?.alsoBlock);

      if (!targetId || targetId === req.user!.id || reason.length < 3) {
        res.status(400).json({ error: 'Please select a valid user and provide a report reason.' });
        return;
      }

      if (req.supabaseAccessToken) {
        await reportNetworkingUserSupabase(req.supabaseAccessToken, {
          reporterId: req.user!.id,
          targetId,
          reason,
          details,
          alsoBlock,
        });
        res.status(201).json({ ok: true });
        return;
      }

      runTransaction(() => {
        db.prepare(
          `INSERT INTO networking_reports (id, reporter_id, reported_id, reason, details)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(generateId(), req.user!.id, targetId, reason, details);

        if (alsoBlock) {
          db.prepare(
            `INSERT OR IGNORE INTO networking_blocks (id, blocker_id, blocked_id) VALUES (?, ?, ?)`,
          ).run(generateId(), req.user!.id, targetId);
        }
      });

      res.status(201).json({ ok: true });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Report user error:', error);
      res.status(500).json({ error: 'Failed to submit safety report.' });
    }
  });

  // ==========================================================================
  // 3. POST-EVENT FEEDBACK & IMPACT REPORTS
  // ==========================================================================
  app.get('/api/participant/feedback', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.supabaseAccessToken) {
        const supaEvents = await fetchAllPublicEventsMapSupabase(req.supabaseAccessToken);
        const feedback = await getParticipantFeedbackSupabase(req.supabaseAccessToken, req.user!.id, (id) => {
          const fromSupa = supaEvents.get(id)?.title;
          if (fromSupa) return fromSupa;
          const row = db.prepare('SELECT title FROM events WHERE id = ?').get(id) as { title: string } | undefined;
          return row?.title;
        });
        res.json({ feedback });
        return;
      }

      const rows = db
        .prepare(
          `SELECT f.*, e.title AS event_title
           FROM event_feedback f
           INNER JOIN events e ON e.id = f.event_id
           WHERE f.participant_id = ?
           ORDER BY f.created_at DESC`,
        )
        .all(req.user!.id) as {
        id: string;
        event_id: string;
        event_title: string;
        participant_id: string;
        rating: number;
        content_rating: number;
        organisation_rating: number;
        comment: string;
        would_recommend: number;
        created_at: string;
      }[];

      res.json({
        feedback: rows.map((f) => ({
          id: f.id,
          eventId: f.event_id,
          eventTitle: f.event_title,
          participantId: f.participant_id,
          rating: f.rating,
          contentRating: f.content_rating,
          organisationRating: f.organisation_rating,
          comment: f.comment,
          wouldRecommend: Boolean(f.would_recommend),
          createdAt: f.created_at,
        })),
      });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Get participant feedback error:', error);
      res.status(500).json({ error: 'Failed to load feedback.' });
    }
  });

  app.post('/api/events/:id/feedback', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const eventId = req.params.id;
      const rating = Number(req.body?.rating);
      const contentRating = Number(req.body?.contentRating ?? rating);
      const organisationRating = Number(req.body?.organisationRating ?? rating);
      const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, 1500) : '';
      const wouldRecommend = req.body?.wouldRecommend !== false;

      if (
        !Number.isInteger(rating) ||
        rating < 1 ||
        rating > 5 ||
        !Number.isInteger(contentRating) ||
        contentRating < 1 ||
        contentRating > 5 ||
        !Number.isInteger(organisationRating) ||
        organisationRating < 1 ||
        organisationRating > 5
      ) {
        res.status(400).json({ error: 'Ratings must be whole numbers between 1 and 5.' });
        return;
      }

      if (req.supabaseAccessToken) {
        const supaEv = isUuid(eventId)
          ? await fetchSingleEventFromSupabase(eventId, req.supabaseAccessToken)
          : null;
        const localEv = !supaEv
          ? (db.prepare('SELECT id, organiser_id, status, event_date FROM events WHERE id = ?').get(eventId) as
              | { id: string; organiser_id: string; status: EventStatus; event_date: string }
              | undefined)
          : undefined;
        const resolved = supaEv
          ? { organiserId: supaEv.organiserId, status: supaEv.status, eventDate: supaEv.eventDate }
          : localEv
            ? { organiserId: localEv.organiser_id, status: localEv.status, eventDate: localEv.event_date }
            : null;
        if (!resolved) {
          res.status(404).json({ error: 'Event not found.' });
          return;
        }
        await submitEventFeedbackSupabase(req.supabaseAccessToken, {
          eventId,
          organiserId: resolved.organiserId,
          eventStatus: resolved.status,
          eventDate: resolved.eventDate,
          participantId: req.user!.id,
          participantName: req.user!.fullName,
          rating,
          contentRating,
          organisationRating,
          comment,
          wouldRecommend,
        });
        notifyOrganiserUpdate(resolved.organiserId, { type: 'feedback_submitted', eventId });
        res.status(201).json({ ok: true });
        return;
      }

      const reg = db
        .prepare(
          `SELECT r.id, r.status, r.checked_in, e.status AS event_status, e.event_date, e.organiser_id
           FROM registrations r
           INNER JOIN events e ON e.id = r.event_id
           WHERE r.event_id = ? AND r.participant_id = ?`,
        )
        .get(eventId, req.user!.id) as
        | {
            id: string;
            status: string;
            checked_in: number;
            event_status: EventStatus;
            event_date: string;
            organiser_id: string;
          }
        | undefined;

      if (!reg || reg.status !== 'confirmed') {
        res.status(403).json({ error: 'Only confirmed participants can submit event feedback.' });
        return;
      }

      const eventStartedOrCompleted =
        reg.event_status === 'completed' || new Date(reg.event_date).getTime() <= Date.now() || Boolean(reg.checked_in);
      if (!eventStartedOrCompleted) {
        res.status(400).json({ error: 'Feedback opens after you check in or once the event concludes.' });
        return;
      }

      const feedbackId = generateId();
      db.prepare(
        `INSERT INTO event_feedback (id, event_id, participant_id, rating, content_rating, organisation_rating, comment, would_recommend)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(event_id, participant_id) DO UPDATE SET
           rating = excluded.rating,
           content_rating = excluded.content_rating,
           organisation_rating = excluded.organisation_rating,
           comment = excluded.comment,
           would_recommend = excluded.would_recommend`,
      ).run(
        feedbackId,
        eventId,
        req.user!.id,
        rating,
        contentRating,
        organisationRating,
        comment,
        wouldRecommend ? 1 : 0,
      );

      notifyOrganiserUpdate(reg.organiser_id, { type: 'feedback_submitted', eventId });
      res.status(201).json({ ok: true });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Submit feedback error:', error);
      res.status(500).json({ error: 'Failed to save feedback.' });
    }
  });

  app.get(
    '/api/organiser/events/:id/impact-report',
    requireAuth,
    requireRole('organiser'),
    async (req: AuthenticatedRequest, res) => {
      try {
        if (req.supabaseAccessToken && isUuid(req.params.id)) {
          const supaEv = await verifySupabaseEventOwnership(req.supabaseAccessToken, req.params.id, req.user!.id);
          if (supaEv) {
            const impact = await fetchOrganiserImpactDataSupabase(req.supabaseAccessToken, supaEv.id);
            const count = impact.feedbackRows.length;
            const avg = (vals: number[]) =>
              vals.length > 0 ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : 0;
            const dist = [1, 2, 3, 4, 5].map((stars) => ({
              stars,
              count: impact.feedbackRows.filter((r) => r.rating === stars).length,
            }));

            const report: ImpactReport = {
              event: {
                id: supaEv.id,
                title: supaEv.title,
                venue: supaEv.venue,
                eventDate: supaEv.eventDate,
                category: supaEv.category,
                status: supaEv.status,
                capacity: supaEv.capacity,
                organiserName: supaEv.organiserName || req.user!.fullName,
                organiserOrganization: supaEv.organiserOrganization ?? req.user!.organization,
              },
              attendance: {
                confirmed: impact.confirmed,
                waitlisted: impact.waitlisted,
                checkedIn: impact.checkedIn,
                attendanceRate: impact.confirmed > 0 ? Math.round((impact.checkedIn / impact.confirmed) * 100) : 0,
                capacityUtilization: supaEv.capacity > 0 ? Math.round((impact.checkedIn / supaEv.capacity) * 100) : 0,
              },
              engagement: {
                sessionBookmarks: 0,
                announcementsPublished: impact.announcementsPublished,
                certificatesIssued: impact.certificatesIssued,
                feedbackResponses: count,
                feedbackResponseRate:
                  impact.checkedIn > 0
                    ? Math.round((count / impact.checkedIn) * 100)
                    : impact.confirmed > 0
                      ? Math.round((count / impact.confirmed) * 100)
                      : 0,
              },
              satisfaction: {
                averageRating: avg(impact.feedbackRows.map((f) => f.rating)),
                averageContentRating: avg(impact.feedbackRows.map((f) => f.content_rating)),
                averageOrganisationRating: avg(impact.feedbackRows.map((f) => f.organisation_rating)),
                recommendationRate:
                  count > 0 ? Math.round((impact.feedbackRows.filter((f) => f.would_recommend).length / count) * 100) : 0,
                ratingDistribution: dist,
              },
              feedbackList: impact.feedbackRows.map((f) => ({
                id: f.id,
                eventId: f.event_id,
                participantId: f.participant_id,
                participantName: f.participant_name || 'Verified Attendee',
                rating: f.rating,
                contentRating: f.content_rating,
                organisationRating: f.organisation_rating,
                comment: f.comment,
                wouldRecommend: Boolean(f.would_recommend),
                createdAt: f.created_at,
              })),
              generatedAt: new Date().toISOString(),
            };
            res.json({ report });
            return;
          }
        }

        const event = verifyEventOwnership(req.params.id, req.user!.id, { allowReadOnlyDemo: true });
        if (!event) {
          res.status(404).json({ error: 'Event not found or access denied.' });
          return;
        }

        const orgProfile = db
          .prepare('SELECT full_name, organization FROM profiles WHERE id = ?')
          .get(event.organiser_id) as { full_name: string; organization: string | null };

        const regCounts = db
          .prepare(
            `SELECT
              SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
              SUM(CASE WHEN status = 'waitlisted' THEN 1 ELSE 0 END) AS waitlisted,
              SUM(CASE WHEN status = 'confirmed' AND checked_in = 1 THEN 1 ELSE 0 END) AS checked_in
             FROM registrations WHERE event_id = ?`,
          )
          .get(event.id) as { confirmed: number | null; waitlisted: number | null; checked_in: number | null };

        const confirmed = Number(regCounts.confirmed || 0);
        const waitlisted = Number(regCounts.waitlisted || 0);
        const checkedIn = Number(regCounts.checked_in || 0);

        const bookmarksRow = db
          .prepare('SELECT COUNT(*) AS count FROM schedule_bookmarks WHERE event_id = ?')
          .get(event.id) as { count: number };
        const annRow = db
          .prepare('SELECT COUNT(*) AS count FROM announcements WHERE event_id = ?')
          .get(event.id) as { count: number };
        const certRow = db
          .prepare(`SELECT COUNT(*) AS count FROM certificates WHERE event_id = ? AND status = 'active'`)
          .get(event.id) as { count: number };

        const fbRows = db
          .prepare(
            `SELECT f.*, p.full_name AS participant_name
             FROM event_feedback f
             INNER JOIN profiles p ON p.id = f.participant_id
             WHERE f.event_id = ?
             ORDER BY f.created_at DESC`,
          )
          .all(event.id) as {
          id: string;
          event_id: string;
          participant_id: string;
          participant_name: string;
          rating: number;
          content_rating: number;
          organisation_rating: number;
          comment: string;
          would_recommend: number;
          created_at: string;
        }[];

        const count = fbRows.length;
        const avg = (vals: number[]) =>
          vals.length > 0 ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : 0;

        const dist = [1, 2, 3, 4, 5].map((stars) => ({
          stars,
          count: fbRows.filter((r) => r.rating === stars).length,
        }));

        const report: ImpactReport = {
          event: {
            id: event.id,
            title: event.title,
            venue: event.venue,
            eventDate: event.event_date,
            category: event.category,
            status: event.status,
            capacity: event.capacity,
            organiserName: orgProfile.full_name,
            organiserOrganization: orgProfile.organization,
          },
          attendance: {
            confirmed,
            waitlisted,
            checkedIn,
            attendanceRate: confirmed > 0 ? Math.round((checkedIn / confirmed) * 100) : 0,
            capacityUtilization: event.capacity > 0 ? Math.round((checkedIn / event.capacity) * 100) : 0,
          },
          engagement: {
            sessionBookmarks: Number(bookmarksRow.count || 0),
            announcementsPublished: Number(annRow.count || 0),
            certificatesIssued: Number(certRow.count || 0),
            feedbackResponses: count,
            feedbackResponseRate:
              checkedIn > 0 ? Math.round((count / checkedIn) * 100) : confirmed > 0 ? Math.round((count / confirmed) * 100) : 0,
          },
          satisfaction: {
            averageRating: avg(fbRows.map((f) => f.rating)),
            averageContentRating: avg(fbRows.map((f) => f.content_rating)),
            averageOrganisationRating: avg(fbRows.map((f) => f.organisation_rating)),
            recommendationRate: count > 0 ? Math.round((fbRows.filter((f) => f.would_recommend).length / count) * 100) : 0,
            ratingDistribution: dist,
          },
          feedbackList: fbRows.map((f) => ({
            id: f.id,
            eventId: f.event_id,
            participantId: f.participant_id,
            participantName: f.participant_name,
            rating: f.rating,
            contentRating: f.content_rating,
            organisationRating: f.organisation_rating,
            comment: f.comment,
            wouldRecommend: Boolean(f.would_recommend),
            createdAt: f.created_at,
          })),
          generatedAt: new Date().toISOString(),
        };

        res.json({ report });
      } catch (error) {
        if (isSupabaseError(error)) {
          res.status(error.status).json({ error: error.message, code: error.code });
          return;
        }
        console.error('Impact report error:', error);
        res.status(500).json({ error: 'Failed to generate impact report.' });
      }
    },
  );

  // ==========================================================================
  // 4. PERSONALISED EVENT SCHEDULE (Bookmarks, Overlap Detection & Reminders)
  // ==========================================================================
  app.get('/api/participant/agenda', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.supabaseAccessToken) {
        const [bookmarks, supaEventsMap] = await Promise.all([
          getBookmarksSupabase(req.supabaseAccessToken, req.user!.id),
          fetchAllPublicEventsMapSupabase(req.supabaseAccessToken),
        ]);

        const resolvedRows = bookmarks
          .map((b) => {
            const supaEv = supaEventsMap.get(b.event_id);
            const supaSess = (supaEv?.schedule || []).find((s) => s.id === b.schedule_id);
            if (supaEv && supaSess) {
              return {
                id: b.id,
                schedule_id: b.schedule_id,
                event_id: b.event_id,
                reminder_minutes: b.reminder_minutes,
                created_at: b.created_at,
                session_title: supaSess.title,
                session_description: supaSess.description,
                start_time: supaSess.startTime,
                end_time: supaSess.endTime,
                location: supaSess.location || 'Main Hall',
                event_title: supaEv.title,
                event_date: supaEv.eventDate,
                event_venue: supaEv.venue,
              };
            }
            const localSess = db
              .prepare(
                `SELECT s.title AS session_title, s.description AS session_description, s.start_time, s.end_time,
                        COALESCE(s.location, 'Main Hall') AS location,
                        e.title AS event_title, e.event_date, e.venue AS event_venue
                 FROM event_schedule s INNER JOIN events e ON e.id = s.event_id
                 WHERE s.id = ?`,
              )
              .get(b.schedule_id) as
              | {
                  session_title: string;
                  session_description: string;
                  start_time: string;
                  end_time: string;
                  location: string;
                  event_title: string;
                  event_date: string;
                  event_venue: string;
                }
              | undefined;
            if (!localSess) return null;
            return {
              id: b.id,
              schedule_id: b.schedule_id,
              event_id: b.event_id,
              reminder_minutes: b.reminder_minutes,
              created_at: b.created_at,
              ...localSess,
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null)
          .sort((a, b) => a.event_date.localeCompare(b.event_date) || a.start_time.localeCompare(b.start_time));

        const agenda: AgendaBookmark[] = resolvedRows.map((row) => {
          const conflicts = resolvedRows.filter(
            (other) =>
              other.id !== row.id &&
              sessionsOverlap(
                { eventDate: row.event_date, startTime: row.start_time, endTime: row.end_time },
                { eventDate: other.event_date, startTime: other.start_time, endTime: other.end_time },
              ),
          );
          return {
            id: row.id,
            scheduleId: row.schedule_id,
            eventId: row.event_id,
            eventTitle: row.event_title,
            eventDate: row.event_date,
            eventVenue: row.event_venue,
            sessionTitle: row.session_title,
            sessionDescription: row.session_description,
            startTime: row.start_time,
            endTime: row.end_time,
            location: row.location,
            reminderMinutes: row.reminder_minutes,
            hasConflict: conflicts.length > 0,
            conflictingSessionTitles: conflicts.map((c) => `${c.session_title} (${c.start_time}–${c.end_time})`),
            createdAt: row.created_at,
          };
        });
        res.json({ agenda });
        return;
      }

      const rows = db
        .prepare(
          `SELECT
            b.id, b.schedule_id, b.event_id, b.reminder_minutes, b.created_at,
            s.title AS session_title, s.description AS session_description, s.start_time, s.end_time,
            COALESCE(s.location, 'Main Hall') AS location,
            e.title AS event_title, e.event_date, e.venue AS event_venue
           FROM schedule_bookmarks b
           INNER JOIN event_schedule s ON s.id = b.schedule_id
           INNER JOIN events e ON e.id = b.event_id
           WHERE b.user_id = ?
           ORDER BY e.event_date ASC, s.start_time ASC`,
        )
        .all(req.user!.id) as {
        id: string;
        schedule_id: string;
        event_id: string;
        reminder_minutes: number;
        created_at: string;
        session_title: string;
        session_description: string;
        start_time: string;
        end_time: string;
        location: string;
        event_title: string;
        event_date: string;
        event_venue: string;
      }[];

      const agenda: AgendaBookmark[] = rows.map((row) => {
        const conflicts = rows.filter(
          (other) =>
            other.id !== row.id &&
            sessionsOverlap(
              { eventDate: row.event_date, startTime: row.start_time, endTime: row.end_time },
              { eventDate: other.event_date, startTime: other.start_time, endTime: other.end_time },
            ),
        );
        return {
          id: row.id,
          scheduleId: row.schedule_id,
          eventId: row.event_id,
          eventTitle: row.event_title,
          eventDate: row.event_date,
          eventVenue: row.event_venue,
          sessionTitle: row.session_title,
          sessionDescription: row.session_description,
          startTime: row.start_time,
          endTime: row.end_time,
          location: row.location,
          reminderMinutes: row.reminder_minutes,
          hasConflict: conflicts.length > 0,
          conflictingSessionTitles: conflicts.map((c) => `${c.session_title} (${c.start_time}–${c.end_time})`),
          createdAt: row.created_at,
        };
      });

      res.json({ agenda });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Get agenda error:', error);
      res.status(500).json({ error: 'Failed to load your personal agenda.' });
    }
  });

  app.post('/api/participant/agenda/bookmarks', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const scheduleId = typeof req.body?.scheduleId === 'string' ? req.body.scheduleId.trim() : '';
      const reminderMinutes = [0, 5, 15, 30, 60].includes(Number(req.body?.reminderMinutes))
        ? Number(req.body.reminderMinutes)
        : 15;
      const allowOverlap = Boolean(req.body?.allowOverlap);

      if (!scheduleId) {
        res.status(400).json({ error: 'Schedule session ID is required.' });
        return;
      }

      if (req.supabaseAccessToken) {
        const supaEventsMap = await fetchAllPublicEventsMapSupabase(req.supabaseAccessToken);
        let target: {
          id: string;
          event_id: string;
          title: string;
          start_time: string;
          end_time: string;
          event_date: string;
          status: EventStatus;
        } | null = null;

        for (const ev of supaEventsMap.values()) {
          const found = (ev.schedule || []).find((s) => s.id === scheduleId);
          if (found) {
            target = {
              id: found.id || scheduleId,
              event_id: ev.id,
              title: found.title,
              start_time: found.startTime,
              end_time: found.endTime,
              event_date: ev.eventDate,
              status: ev.status,
            };
            break;
          }
        }
        if (!target) {
          const localTarget = db
            .prepare(
              `SELECT s.id, s.event_id, s.title, s.start_time, s.end_time, e.event_date, e.status
               FROM event_schedule s INNER JOIN events e ON e.id = s.event_id
               WHERE s.id = ?`,
            )
            .get(scheduleId) as typeof target | undefined;
          if (localTarget) target = localTarget;
        }
        if (!target || target.status === 'draft') {
          res.status(404).json({ error: 'Session not found.' });
          return;
        }

        const existingBookmarks = await getBookmarksSupabase(req.supabaseAccessToken, req.user!.id);
        if (existingBookmarks.some((b) => b.schedule_id === scheduleId)) {
          res.status(200).json({ ok: true, alreadyBookmarked: true, conflicts: [] });
          return;
        }

        const conflicts: string[] = [];
        for (const b of existingBookmarks) {
          const supaEv = supaEventsMap.get(b.event_id);
          const supaSess = (supaEv?.schedule || []).find((s) => s.id === b.schedule_id);
          let other: { title: string; start_time: string; end_time: string; event_date: string } | undefined;
          if (supaEv && supaSess) {
            other = {
              title: supaSess.title,
              start_time: supaSess.startTime,
              end_time: supaSess.endTime,
              event_date: supaEv.eventDate,
            };
          } else {
            other = db
              .prepare(
                `SELECT s.title, s.start_time, s.end_time, e.event_date
                 FROM event_schedule s INNER JOIN events e ON e.id = s.event_id WHERE s.id = ?`,
              )
              .get(b.schedule_id) as typeof other;
          }
          if (
            other &&
            sessionsOverlap(
              { eventDate: target.event_date, startTime: target.start_time, endTime: target.end_time },
              { eventDate: other.event_date, startTime: other.start_time, endTime: other.end_time },
            )
          ) {
            conflicts.push(`${other.title} (${other.start_time}–${other.end_time})`);
          }
        }

        if (conflicts.length > 0 && !allowOverlap) {
          res.status(409).json({
            error: `Schedule overlap detected with: ${conflicts.join(', ')}.`,
            code: 'OVERLAP_CONFLICT',
            conflicts,
          });
          return;
        }

        await addBookmarkSupabase(req.supabaseAccessToken, {
          userId: req.user!.id,
          scheduleId: target.id,
          eventId: target.event_id,
          reminderMinutes,
        });
        res.status(201).json({ ok: true, conflicts });
        return;
      }

      const target = db
        .prepare(
          `SELECT s.id, s.event_id, s.title, s.start_time, s.end_time, e.event_date, e.status
           FROM event_schedule s
           INNER JOIN events e ON e.id = s.event_id
           WHERE s.id = ?`,
        )
        .get(scheduleId) as
        | {
            id: string;
            event_id: string;
            title: string;
            start_time: string;
            end_time: string;
            event_date: string;
            status: EventStatus;
          }
        | undefined;

      if (!target || target.status === 'draft') {
        res.status(404).json({ error: 'Session not found.' });
        return;
      }

      const existingBookmarks = db
        .prepare(
          `SELECT b.schedule_id, s.title, s.start_time, s.end_time, e.event_date
           FROM schedule_bookmarks b
           INNER JOIN event_schedule s ON s.id = b.schedule_id
           INNER JOIN events e ON e.id = b.event_id
           WHERE b.user_id = ?`,
        )
        .all(req.user!.id) as {
        schedule_id: string;
        title: string;
        start_time: string;
        end_time: string;
        event_date: string;
      }[];

      if (existingBookmarks.some((b) => b.schedule_id === scheduleId)) {
        res.status(200).json({ ok: true, alreadyBookmarked: true, conflicts: [] });
        return;
      }

      const conflicts = existingBookmarks
        .filter((b) =>
          sessionsOverlap(
            { eventDate: target.event_date, startTime: target.start_time, endTime: target.end_time },
            { eventDate: b.event_date, startTime: b.start_time, endTime: b.end_time },
          ),
        )
        .map((c) => `${c.title} (${c.start_time}–${c.end_time})`);

      if (conflicts.length > 0 && !allowOverlap) {
        res.status(409).json({
          error: `Schedule overlap detected with: ${conflicts.join(', ')}.`,
          code: 'OVERLAP_CONFLICT',
          conflicts,
        });
        return;
      }

      db.prepare(
        `INSERT INTO schedule_bookmarks (id, user_id, schedule_id, event_id, reminder_minutes)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(generateId(), req.user!.id, target.id, target.event_id, reminderMinutes);

      res.status(201).json({ ok: true, conflicts });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Add bookmark error:', error);
      res.status(500).json({ error: 'Failed to bookmark session.' });
    }
  });

  app.patch('/api/participant/agenda/bookmarks/:scheduleId', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const reminderMinutes = Number(req.body?.reminderMinutes);
      if (![0, 5, 15, 30, 60].includes(reminderMinutes)) {
        res.status(400).json({ error: 'Reminder must be 0, 5, 15, 30, or 60 minutes.' });
        return;
      }
      if (req.supabaseAccessToken) {
        await updateBookmarkReminderSupabase(
          req.supabaseAccessToken,
          req.user!.id,
          req.params.scheduleId,
          reminderMinutes,
        );
        res.json({ ok: true, reminderMinutes });
        return;
      }
      db.prepare('UPDATE schedule_bookmarks SET reminder_minutes = ? WHERE user_id = ? AND schedule_id = ?').run(
        reminderMinutes,
        req.user!.id,
        req.params.scheduleId,
      );
      res.json({ ok: true, reminderMinutes });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Update bookmark reminder error:', error);
      res.status(500).json({ error: 'Failed to update reminder.' });
    }
  });

  app.delete('/api/participant/agenda/bookmarks/:scheduleId', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.supabaseAccessToken) {
        await deleteBookmarkSupabase(req.supabaseAccessToken, req.user!.id, req.params.scheduleId);
        res.json({ ok: true });
        return;
      }
      db.prepare('DELETE FROM schedule_bookmarks WHERE user_id = ? AND schedule_id = ?').run(
        req.user!.id,
        req.params.scheduleId,
      );
      res.json({ ok: true });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Remove bookmark error:', error);
      res.status(500).json({ error: 'Failed to remove session bookmark.' });
    }
  });

  // ==========================================================================
  // 5. LOST & FOUND (Participant reports + Organiser moderation, zero contact leak)
  // ==========================================================================
  app.get('/api/lost-found', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const eventId = typeof req.query.eventId === 'string' ? req.query.eventId.trim() : '';
      if (req.supabaseAccessToken) {
        const supaEvents = await fetchAllPublicEventsMapSupabase(req.supabaseAccessToken);
        const items = await listLostFoundSupabase(
          req.supabaseAccessToken,
          req.user!.id,
          eventId,
          (id) => {
            const fromSupa = supaEvents.get(id)?.title;
            if (fromSupa) return fromSupa;
            const row = db.prepare('SELECT title FROM events WHERE id = ?').get(id) as { title: string } | undefined;
            return row?.title;
          },
          'participant',
        );
        res.json({ items });
        return;
      }

      const conditions = [`(l.status IN ('approved', 'matched', 'returned') OR l.reporter_id = ?)`];
      const params: string[] = [req.user!.id];

      if (eventId && eventId !== 'all') {
        conditions.push('l.event_id = ?');
        params.push(eventId);
      }

      const rows = db
        .prepare(
          `SELECT
            l.id, l.event_id, e.title AS event_title, l.reporter_id, p.full_name AS reporter_name,
            l.report_type, l.item_name, l.description, l.location_hint, l.photo_url,
            l.status, l.moderation_note, l.created_at, l.updated_at
           FROM lost_found_items l
           INNER JOIN events e ON e.id = l.event_id
           INNER JOIN profiles p ON p.id = l.reporter_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY l.created_at DESC`,
        )
        .all(...params) as {
        id: string;
        event_id: string;
        event_title: string;
        reporter_id: string;
        reporter_name: string;
        report_type: LostFoundType;
        item_name: string;
        description: string;
        location_hint: string;
        photo_url: string | null;
        status: LostFoundStatus;
        moderation_note: string;
        created_at: string;
        updated_at: string;
      }[];

      res.json({
        items: rows.map((r) => ({
          id: r.id,
          eventId: r.event_id,
          eventTitle: r.event_title,
          reporterId: r.reporter_id,
          reporterName: r.reporter_id === req.user!.id ? r.reporter_name : `${r.reporter_name.split(' ')[0]} (Verified Attendee)`,
          reportType: r.report_type,
          itemName: r.item_name,
          description: r.description,
          locationHint: r.location_hint,
          photoUrl: r.photo_url,
          status: r.status,
          moderationNote: r.moderation_note,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Get lost & found error:', error);
      res.status(500).json({ error: 'Failed to load lost & found items.' });
    }
  });

  app.post('/api/lost-found', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const eventId = typeof req.body?.eventId === 'string' ? req.body.eventId.trim() : '';
      const reportType: LostFoundType = req.body?.reportType === 'found' ? 'found' : 'lost';
      const itemName = typeof req.body?.itemName === 'string' ? req.body.itemName.trim() : '';
      const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
      const locationHint = typeof req.body?.locationHint === 'string' ? req.body.locationHint.trim().slice(0, 140) : '';
      const contactNote = typeof req.body?.contactNote === 'string' ? req.body.contactNote.trim().slice(0, 200) : '';
      const photoUrl = sanitizePhotoUrl(req.body?.photoUrl);

      if (!eventId) {
        res.status(400).json({ error: 'Please select the event associated with this item.' });
        return;
      }
      if (itemName.length < 2 || itemName.length > 100) {
        res.status(400).json({ error: 'Item name must be 2–100 characters.' });
        return;
      }
      if (description.length < 5 || description.length > 800) {
        res.status(400).json({ error: 'Please provide a brief description (5–800 characters).' });
        return;
      }
      if (req.body?.photoUrl && !photoUrl) {
        res.status(400).json({ error: 'Photo must be a valid HTTPS URL or PNG/JPEG/WEBP image under 750KB.' });
        return;
      }

      if (req.supabaseAccessToken) {
        const supaEv = isUuid(eventId)
          ? await fetchSingleEventFromSupabase(eventId, req.supabaseAccessToken)
          : null;
        const localEv = !supaEv
          ? (db
              .prepare(`SELECT id, organiser_id, title FROM events WHERE id = ? AND status IN ('published', 'completed')`)
              .get(eventId) as { id: string; organiser_id: string; title: string } | undefined)
          : undefined;
        const organiserId = supaEv?.organiserId || localEv?.organiser_id;
        if (!organiserId || (supaEv && supaEv.status !== 'published' && supaEv.status !== 'completed')) {
          res.status(404).json({ error: 'Selected event was not found.' });
          return;
        }
        const created = await createLostFoundSupabase(req.supabaseAccessToken, {
          eventId,
          organiserId,
          reporterId: req.user!.id,
          reporterName: req.user!.fullName,
          reportType,
          itemName,
          description,
          locationHint,
          photoUrl,
          contactNote,
        });
        notifyOrganiserUpdate(organiserId, { type: 'lost_found_reported', eventId, itemId: created.id });
        res.status(201).json(created);
        return;
      }

      const event = db
        .prepare(`SELECT id, organiser_id, title FROM events WHERE id = ? AND status IN ('published', 'completed')`)
        .get(eventId) as { id: string; organiser_id: string; title: string } | undefined;

      if (!event) {
        res.status(404).json({ error: 'Selected event was not found.' });
        return;
      }

      const id = generateId();
      db.prepare(
        `INSERT INTO lost_found_items (id, event_id, reporter_id, report_type, item_name, description, location_hint, photo_url, contact_note, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      ).run(id, eventId, req.user!.id, reportType, itemName, description, locationHint, photoUrl, contactNote);

      notifyOrganiserUpdate(event.organiser_id, { type: 'lost_found_reported', eventId, itemId: id });
      res.status(201).json({ id, status: 'pending' });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Report lost & found error:', error);
      res.status(500).json({ error: 'Failed to submit lost & found report.' });
    }
  });

  app.get('/api/organiser/lost-found', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
    try {
      const eventId = typeof req.query.eventId === 'string' ? req.query.eventId.trim() : '';
      const includeDemo = req.query.includeDemo === 'true';

      if (req.supabaseAccessToken) {
        const supaEvents = await fetchAllPublicEventsMapSupabase(req.supabaseAccessToken);
        const items = await listLostFoundSupabase(
          req.supabaseAccessToken,
          req.user!.id,
          eventId,
          (id) => {
            const fromSupa = supaEvents.get(id)?.title;
            if (fromSupa) return fromSupa;
            const row = db.prepare('SELECT title FROM events WHERE id = ?').get(id) as { title: string } | undefined;
            return row?.title;
          },
          'organiser',
        );
        res.json({ items });
        return;
      }

      const conditions = [includeDemo ? '(e.organiser_id = ? OR COALESCE(e.is_demo, 0) = 1)' : 'e.organiser_id = ?'];
      const params: string[] = [req.user!.id];
      if (eventId && eventId !== 'all') {
        conditions.push('l.event_id = ?');
        params.push(eventId);
      }

      const rows = db
        .prepare(
          `SELECT
            l.*, e.title AS event_title, p.full_name AS reporter_name
           FROM lost_found_items l
           INNER JOIN events e ON e.id = l.event_id
           INNER JOIN profiles p ON p.id = l.reporter_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY
             CASE l.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 WHEN 'matched' THEN 2 WHEN 'returned' THEN 3 ELSE 4 END,
             l.created_at DESC`,
        )
        .all(...params) as {
        id: string;
        event_id: string;
        event_title: string;
        reporter_id: string;
        reporter_name: string;
        report_type: LostFoundType;
        item_name: string;
        description: string;
        location_hint: string;
        photo_url: string | null;
        contact_note: string;
        status: LostFoundStatus;
        moderation_note: string;
        created_at: string;
        updated_at: string;
      }[];

      res.json({
        items: rows.map((r) => ({
          id: r.id,
          eventId: r.event_id,
          eventTitle: r.event_title,
          reporterId: r.reporter_id,
          reporterName: r.reporter_name,
          reportType: r.report_type,
          itemName: r.item_name,
          description: r.description,
          locationHint: r.location_hint,
          photoUrl: r.photo_url,
          contactNote: r.contact_note,
          status: r.status,
          moderationNote: r.moderation_note,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Organiser lost & found error:', error);
      res.status(500).json({ error: 'Failed to load lost & found moderation queue.' });
    }
  });

  app.patch('/api/organiser/lost-found/:id', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
    try {
      const nextStatus = req.body?.status as LostFoundStatus;
      const moderationNote = typeof req.body?.moderationNote === 'string' ? req.body.moderationNote.trim().slice(0, 300) : '';

      if (!VALID_LOST_FOUND_STATUSES.includes(nextStatus)) {
        res.status(400).json({ error: 'Invalid status.' });
        return;
      }

      if (req.supabaseAccessToken) {
        const result = await moderateLostFoundSupabase(
          req.supabaseAccessToken,
          req.params.id,
          req.user!.id,
          nextStatus,
          moderationNote,
        );
        res.json(result);
        return;
      }

      const item = db
        .prepare(
          `SELECT l.id, l.reporter_id, l.item_name, l.event_id, e.organiser_id, e.title AS event_title
           FROM lost_found_items l
           INNER JOIN events e ON e.id = l.event_id
           WHERE l.id = ?`,
        )
        .get(req.params.id) as
        | {
            id: string;
            reporter_id: string;
            item_name: string;
            event_id: string;
            organiser_id: string;
            event_title: string;
          }
        | undefined;

      if (!item || item.organiser_id !== req.user!.id) {
        res.status(404).json({ error: 'Report not found or access denied.' });
        return;
      }

      runTransaction(() => {
        db.prepare(
          `UPDATE lost_found_items
           SET status = ?, moderation_note = ?, moderated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
           WHERE id = ?`,
        ).run(nextStatus, moderationNote, req.user!.id, item.id);

        if (nextStatus === 'matched' || nextStatus === 'returned' || nextStatus === 'approved') {
          db.prepare(
            `INSERT INTO notifications (id, user_id, event_id, type, title, message)
             VALUES (?, ?, ?, 'lost_found_update', ?, ?)`,
          ).run(
            generateId(),
            item.reporter_id,
            item.event_id,
            `Lost & Found Update: ${item.item_name}`,
            `Your report for "${item.item_name}" (${item.event_title}) is now marked as ${nextStatus}.${moderationNote ? ` Desk note: ${moderationNote}` : ''}`,
          );
        }
      });

      res.json({ ok: true, status: nextStatus });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Moderate lost & found error:', error);
      res.status(500).json({ error: 'Failed to update lost & found item.' });
    }
  });

  // ==========================================================================
  // 6. EVENT BUDGET TRACKER (Strictly Organiser-Only & Event-Owner Isolated)
  // ==========================================================================
  app.get('/api/organiser/events/:id/budget', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
    try {
      if (req.supabaseAccessToken && isUuid(req.params.id)) {
        const supaEv = await verifySupabaseEventOwnership(req.supabaseAccessToken, req.params.id, req.user!.id);
        if (supaEv) {
          const budget = await getEventBudgetSupabase(req.supabaseAccessToken, supaEv.id, supaEv.title);
          res.json({ budget });
          return;
        }
      }

      const event = verifyEventOwnership(req.params.id, req.user!.id, { allowReadOnlyDemo: true });
      if (!event) {
        res.status(404).json({ error: 'Event not found or access denied.' });
        return;
      }

      const budgetRow = db
        .prepare('SELECT planned_budget, currency, notes FROM event_budgets WHERE event_id = ?')
        .get(event.id) as { planned_budget: number; currency: string; notes: string } | undefined;

      const expenseRows = db
        .prepare(
          `SELECT id, event_id, category, description, amount, expense_date, vendor, created_at
           FROM event_expenses
           WHERE event_id = ?
           ORDER BY expense_date DESC, created_at DESC`,
        )
        .all(event.id) as {
        id: string;
        event_id: string;
        category: string;
        description: string;
        amount: number;
        expense_date: string;
        vendor: string;
        created_at: string;
      }[];

      const plannedBudget = Number(budgetRow?.planned_budget || 0);
      const actualExpenses = Math.round(expenseRows.reduce((sum, e) => sum + Number(e.amount), 0) * 100) / 100;
      const remainingBalance = Math.round((plannedBudget - actualExpenses) * 100) / 100;
      const utilizationPercent = plannedBudget > 0 ? Math.round((actualExpenses / plannedBudget) * 100) : 0;

      const catTotals = new Map<string, number>();
      for (const e of expenseRows) {
        catTotals.set(e.category, (catTotals.get(e.category) || 0) + Number(e.amount));
      }

      const categoryBreakdown = Array.from(catTotals.entries())
        .map(([category, amount]) => ({
          category,
          amount: Math.round(amount * 100) / 100,
          sharePercent: actualExpenses > 0 ? Math.round((amount / actualExpenses) * 100) : 0,
        }))
        .sort((a, b) => b.amount - a.amount);

      const summary: EventBudgetSummary = {
        eventId: event.id,
        eventTitle: event.title,
        plannedBudget,
        currency: budgetRow?.currency || 'USD',
        notes: budgetRow?.notes || '',
        actualExpenses,
        remainingBalance,
        utilizationPercent,
        categoryBreakdown,
        expenses: expenseRows.map((e) => ({
          id: e.id,
          eventId: e.event_id,
          category: e.category,
          description: e.description,
          amount: Number(e.amount),
          expenseDate: e.expense_date,
          vendor: e.vendor,
          createdAt: e.created_at,
        })),
      };

      res.json({ budget: summary });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Get event budget error:', error);
      res.status(500).json({ error: 'Failed to load event budget.' });
    }
  });

  app.put('/api/organiser/events/:id/budget', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
    try {
      const plannedBudget = Number(req.body?.plannedBudget);
      const currency = typeof req.body?.currency === 'string' && VALID_CURRENCIES.includes(req.body.currency)
        ? req.body.currency
        : 'USD';
      const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 500) : '';

      if (Number.isNaN(plannedBudget) || plannedBudget < 0 || plannedBudget > 100_000_000) {
        res.status(400).json({ error: 'Planned budget must be a non-negative number.' });
        return;
      }

      if (req.supabaseAccessToken && isUuid(req.params.id)) {
        const supaEv = await verifySupabaseEventOwnership(req.supabaseAccessToken, req.params.id, req.user!.id);
        if (supaEv) {
          await upsertEventBudgetSupabase(req.supabaseAccessToken, {
            eventId: supaEv.id,
            organiserId: req.user!.id,
            plannedBudget,
            currency,
            notes,
          });
          res.json({ ok: true });
          return;
        }
      }

      const event = verifyEventOwnership(req.params.id, req.user!.id);
      if (!event) {
        res.status(404).json({ error: 'Event not found or access denied.' });
        return;
      }

      db.prepare(
        `INSERT INTO event_budgets (event_id, planned_budget, currency, notes, updated_at)
         VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
         ON CONFLICT(event_id) DO UPDATE SET
           planned_budget = excluded.planned_budget,
           currency = excluded.currency,
           notes = excluded.notes,
           updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`,
      ).run(event.id, Math.round(plannedBudget * 100) / 100, currency, notes);

      res.json({ ok: true });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Update budget error:', error);
      res.status(500).json({ error: 'Failed to update event budget.' });
    }
  });

  app.post('/api/organiser/events/:id/expenses', requireAuth, requireRole('organiser'), async (req: AuthenticatedRequest, res) => {
    try {
      const category =
        typeof req.body?.category === 'string' && VALID_EXPENSE_CATEGORIES.includes(req.body.category)
          ? req.body.category
          : 'Other';
      const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
      const vendor = typeof req.body?.vendor === 'string' ? req.body.vendor.trim().slice(0, 100) : '';
      const amount = Number(req.body?.amount);
      const expenseDate = typeof req.body?.expenseDate === 'string' ? req.body.expenseDate.trim() : '';

      if (description.length < 2 || description.length > 200) {
        res.status(400).json({ error: 'Expense description must be 2–200 characters.' });
        return;
      }
      if (Number.isNaN(amount) || amount <= 0 || amount > 100_000_000) {
        res.status(400).json({ error: 'Expense amount must be greater than 0.' });
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) {
        res.status(400).json({ error: 'Expense date must be in YYYY-MM-DD format.' });
        return;
      }

      if (req.supabaseAccessToken && isUuid(req.params.id)) {
        const supaEv = await verifySupabaseEventOwnership(req.supabaseAccessToken, req.params.id, req.user!.id);
        if (supaEv) {
          const result = await addEventExpenseSupabase(req.supabaseAccessToken, {
            eventId: supaEv.id,
            organiserId: req.user!.id,
            category,
            description,
            amount,
            expenseDate,
            vendor,
          });
          res.status(201).json(result);
          return;
        }
      }

      const event = verifyEventOwnership(req.params.id, req.user!.id);
      if (!event) {
        res.status(404).json({ error: 'Event not found or access denied.' });
        return;
      }

      const id = generateId();
      db.prepare(
        `INSERT INTO event_expenses (id, event_id, category, description, amount, expense_date, vendor, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, event.id, category, description, Math.round(amount * 100) / 100, expenseDate, vendor, req.user!.id);

      res.status(201).json({ id });
    } catch (error) {
      if (isSupabaseError(error)) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Add expense error:', error);
      res.status(500).json({ error: 'Failed to record expense.' });
    }
  });

  app.delete(
    '/api/organiser/events/:id/expenses/:expenseId',
    requireAuth,
    requireRole('organiser'),
    async (req: AuthenticatedRequest, res) => {
      try {
        if (req.supabaseAccessToken && isUuid(req.params.id)) {
          const supaEv = await verifySupabaseEventOwnership(req.supabaseAccessToken, req.params.id, req.user!.id);
          if (supaEv) {
            await deleteEventExpenseSupabase(req.supabaseAccessToken, supaEv.id, req.params.expenseId, req.user!.id);
            res.json({ ok: true });
            return;
          }
        }

        const event = verifyEventOwnership(req.params.id, req.user!.id);
        if (!event) {
          res.status(404).json({ error: 'Event not found or access denied.' });
          return;
        }
        db.prepare('DELETE FROM event_expenses WHERE id = ? AND event_id = ?').run(req.params.expenseId, event.id);
        res.json({ ok: true });
      } catch (error) {
        if (isSupabaseError(error)) {
          res.status(error.status).json({ error: error.message, code: error.code });
          return;
        }
        console.error('Delete expense error:', error);
        res.status(500).json({ error: 'Failed to delete expense.' });
      }
    },
  );

  // ==========================================================================
  // 7. ENHANCED DIGITAL CERTIFICATES (Organiser Issue/Revoke/Templates + Public Verify)
  // ==========================================================================
  app.get(
    '/api/organiser/events/:id/certificates',
    requireAuth,
    requireRole('organiser'),
    async (req: AuthenticatedRequest, res) => {
      try {
        if (req.supabaseAccessToken && isUuid(req.params.id)) {
          const supaEv = await verifySupabaseEventOwnership(req.supabaseAccessToken, req.params.id, req.user!.id);
          if (supaEv) {
            const records = await listOrganiserCertificatesSupabase(req.supabaseAccessToken, supaEv.id);
            res.json({ records });
            return;
          }
        }

        const event = verifyEventOwnership(req.params.id, req.user!.id, { allowReadOnlyDemo: true });
        if (!event) {
          res.status(404).json({ error: 'Event not found or access denied.' });
          return;
        }

        const rows = db
          .prepare(
            `SELECT
              r.id AS registration_id, r.participant_id, r.registration_code, r.checked_in, r.checked_in_at,
              p.full_name AS participant_name, p.email AS participant_email,
              c.id AS cert_id, c.certificate_code, c.template, c.status AS cert_status,
              c.issued_at, c.revoked_at, c.revoked_reason
             FROM registrations r
             INNER JOIN profiles p ON p.id = r.participant_id
             LEFT JOIN certificates c ON c.registration_id = r.id
             WHERE r.event_id = ? AND r.status = 'confirmed'
             ORDER BY r.checked_in DESC, p.full_name ASC`,
          )
          .all(event.id) as {
          registration_id: string;
          participant_id: string;
          registration_code: string;
          checked_in: number;
          checked_in_at: string | null;
          participant_name: string;
          participant_email: string;
          cert_id: string | null;
          certificate_code: string | null;
          template: CertificateTemplate | null;
          cert_status: CertificateStatus | null;
          issued_at: string | null;
          revoked_at: string | null;
          revoked_reason: string | null;
        }[];

        res.json({
          records: rows.map((r) => ({
            registrationId: r.registration_id,
            participantId: r.participant_id,
            participantName: r.participant_name,
            participantEmail: r.participant_email,
            registrationCode: r.registration_code,
            checkedIn: Boolean(r.checked_in),
            checkedInAt: r.checked_in_at,
            certificate: r.cert_id
              ? {
                  id: r.cert_id,
                  certificateCode: r.certificate_code!,
                  template: r.template || 'classic',
                  status: r.cert_status || 'active',
                  issuedAt: r.issued_at!,
                  revokedAt: r.revoked_at,
                  revokedReason: r.revoked_reason,
                }
              : null,
          })),
        });
      } catch (error) {
        if (isSupabaseError(error)) {
          res.status(error.status).json({ error: error.message, code: error.code });
          return;
        }
        console.error('Organiser certificates list error:', error);
        res.status(500).json({ error: 'Failed to load certificates.' });
      }
    },
  );

  app.post(
    '/api/organiser/events/:id/certificates/issue',
    requireAuth,
    requireRole('organiser'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const registrationId = typeof req.body?.registrationId === 'string' ? req.body.registrationId.trim() : '';
        const template: CertificateTemplate = VALID_TEMPLATES.includes(req.body?.template)
          ? req.body.template
          : 'classic';

        if (!registrationId) {
          res.status(400).json({ error: 'Registration ID is required.' });
          return;
        }

        if (req.supabaseAccessToken && isUuid(req.params.id)) {
          const supaEv = await verifySupabaseEventOwnership(req.supabaseAccessToken, req.params.id, req.user!.id);
          if (supaEv) {
            const result = await issueOrganiserCertificateSupabase(
              req.supabaseAccessToken,
              supaEv,
              req.user!.id,
              registrationId,
              template,
            );
            res.status(201).json(result);
            return;
          }
        }

        const event = verifyEventOwnership(req.params.id, req.user!.id);
        if (!event) {
          res.status(404).json({ error: 'Event not found or access denied.' });
          return;
        }

        const reg = db
          .prepare('SELECT id, event_id, participant_id, status, checked_in FROM registrations WHERE id = ? AND event_id = ?')
          .get(registrationId, event.id) as
          | { id: string; event_id: string; participant_id: string; status: string; checked_in: number }
          | undefined;

        if (!reg) {
          res.status(404).json({ error: 'Registration not found for this event.' });
          return;
        }
        if (reg.status !== 'confirmed' || !reg.checked_in) {
          res.status(400).json({ error: 'Certificates can only be issued to confirmed attendees who checked in.' });
          return;
        }

        const existing = db
          .prepare('SELECT id, certificate_code FROM certificates WHERE registration_id = ?')
          .get(reg.id) as { id: string; certificate_code: string } | undefined;

        let certCode: string;
        if (existing) {
          certCode = existing.certificate_code;
          db.prepare(
            `UPDATE certificates
             SET status = 'active', template = ?, issued_by = ?, revoked_at = NULL, revoked_reason = NULL
             WHERE id = ?`,
          ).run(template, req.user!.id, existing.id);
        } else {
          certCode = generateCertificateCode();
          db.prepare(
            `INSERT INTO certificates (id, registration_id, event_id, participant_id, certificate_code, template, status, issued_by)
             VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
          ).run(generateId(), reg.id, event.id, reg.participant_id, certCode, template, req.user!.id);
        }

        res.status(201).json({ ok: true, certificateCode: certCode, template, status: 'active' });
      } catch (error) {
        if (isSupabaseError(error)) {
          res.status(error.status).json({ error: error.message, code: error.code });
          return;
        }
        console.error('Issue certificate error:', error);
        res.status(500).json({ error: 'Failed to issue certificate.' });
      }
    },
  );

  app.patch(
    '/api/organiser/certificates/:certId/revoke',
    requireAuth,
    requireRole('organiser'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : 'Revoked by organiser';

        if (req.supabaseAccessToken && isUuid(req.params.certId)) {
          const result = await revokeOrganiserCertificateSupabase(
            req.supabaseAccessToken,
            req.params.certId,
            req.user!.id,
            reason,
          );
          res.json(result);
          return;
        }

        const cert = db
          .prepare(
            `SELECT c.id, c.participant_id, c.event_id, e.organiser_id, e.title AS event_title
             FROM certificates c
             INNER JOIN events e ON e.id = c.event_id
             WHERE c.id = ?`,
          )
          .get(req.params.certId) as
          | { id: string; participant_id: string; event_id: string; organiser_id: string; event_title: string }
          | undefined;

        if (!cert || cert.organiser_id !== req.user!.id) {
          res.status(404).json({ error: 'Certificate not found or access denied.' });
          return;
        }

        db.prepare(
          `UPDATE certificates
           SET status = 'revoked', revoked_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), revoked_reason = ?
           WHERE id = ?`,
        ).run(reason, cert.id);

        res.json({ ok: true, status: 'revoked' });
      } catch (error) {
        if (isSupabaseError(error)) {
          res.status(error.status).json({ error: error.message, code: error.code });
          return;
        }
        console.error('Revoke certificate error:', error);
        res.status(500).json({ error: 'Failed to revoke certificate.' });
      }
    },
  );

  app.patch(
    '/api/organiser/events/:id/certificates/template',
    requireAuth,
    requireRole('organiser'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const template: CertificateTemplate = VALID_TEMPLATES.includes(req.body?.template)
          ? req.body.template
          : 'classic';

        if (req.supabaseAccessToken && isUuid(req.params.id)) {
          const supaEv = await verifySupabaseEventOwnership(req.supabaseAccessToken, req.params.id, req.user!.id);
          if (supaEv) {
            const result = await updateEventCertificateTemplateSupabase(
              req.supabaseAccessToken,
              supaEv.id,
              req.user!.id,
              template,
            );
            res.json(result);
            return;
          }
        }

        const event = verifyEventOwnership(req.params.id, req.user!.id);
        if (!event) {
          res.status(404).json({ error: 'Event not found or access denied.' });
          return;
        }
        db.prepare('UPDATE certificates SET template = ? WHERE event_id = ?').run(template, event.id);
        res.json({ ok: true, template });
      } catch (error) {
        if (isSupabaseError(error)) {
          res.status(error.status).json({ error: error.message, code: error.code });
          return;
        }
        console.error('Update certificate template error:', error);
        res.status(500).json({ error: 'Failed to update certificate template.' });
      }
    },
  );

  // Public certificate verification endpoint (non-sensitive fields only)
  app.get('/api/certificates/verify/:code', async (req, res) => {
    try {
      const code = (req.params.code || '').trim();
      if (!code || code.length > 64) {
        const notFound: CertificateVerificationResult = { found: false, valid: false, status: 'not_found' };
        res.status(404).json(notFound);
        return;
      }

      // Check permanent Supabase PostgreSQL store first
      const supaCert = await verifyCertificateInSupabase(code);
      if (supaCert) {
        const result: CertificateVerificationResult = {
          found: true,
          valid: supaCert.status === 'active',
          status: supaCert.status,
          certificate: {
            certificateCode: supaCert.certificateCode,
            template: supaCert.template || 'classic',
            participantName: supaCert.participantName,
            eventTitle: supaCert.eventTitle,
            eventDate: supaCert.eventDate,
            venue: supaCert.venue,
            organiserName: supaCert.organiserName,
            organiserOrganization: supaCert.organiserOrganization,
            issuedAt: supaCert.issuedAt,
            revokedAt: supaCert.revokedAt,
            revokedReason: supaCert.revokedReason,
          },
        };
        res.json(result);
        return;
      }

      const row = db
        .prepare(
          `SELECT
            c.certificate_code, c.template, c.status, c.issued_at, c.revoked_at, c.revoked_reason,
            part.full_name AS participant_name,
            e.title AS event_title, e.event_date, e.venue,
            org.full_name AS organiser_name, org.organization AS organiser_organization
           FROM certificates c
           INNER JOIN events e ON e.id = c.event_id
           INNER JOIN profiles part ON part.id = c.participant_id
           INNER JOIN profiles org ON org.id = e.organiser_id
           WHERE UPPER(c.certificate_code) = UPPER(?)`,
        )
        .get(code) as
        | {
            certificate_code: string;
            template: CertificateTemplate;
            status: CertificateStatus;
            issued_at: string;
            revoked_at: string | null;
            revoked_reason: string | null;
            participant_name: string;
            event_title: string;
            event_date: string;
            venue: string;
            organiser_name: string;
            organiser_organization: string | null;
          }
        | undefined;

      if (!row) {
        const notFound: CertificateVerificationResult = { found: false, valid: false, status: 'not_found' };
        res.status(404).json(notFound);
        return;
      }

      const result: CertificateVerificationResult = {
        found: true,
        valid: row.status === 'active',
        status: row.status,
        certificate: {
          certificateCode: row.certificate_code,
          template: row.template || 'classic',
          participantName: row.participant_name,
          eventTitle: row.event_title,
          eventDate: row.event_date,
          venue: row.venue,
          organiserName: row.organiser_name,
          organiserOrganization: row.organiser_organization,
          issuedAt: row.issued_at,
          revokedAt: row.revoked_at,
          revokedReason: row.revoked_reason,
        },
      };

      res.json(result);
    } catch (error) {
      console.error('Verify certificate error:', error);
      res.status(500).json({ error: 'Unable to verify certificate right now.' });
    }
  });
}
