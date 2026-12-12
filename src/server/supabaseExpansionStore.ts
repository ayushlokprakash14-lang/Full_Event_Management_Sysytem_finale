import { generateCertificateCode } from './db.ts';
import {
  classifyStoreError,
  fetchAllOrganiserRegistrationsFromSupabase,
  fetchOrganiserEventsFromSupabase,
  fetchPublishedEventsFromSupabase,
  fetchSingleEventFromSupabase,
  isUuid,
  supabasePgRequest,
} from './supabaseStore.ts';
import {
  fetchEventRegistrationsForOrganiserFromSupabase,
  fetchMyRegistrationsFromSupabase,
  SupabaseRegistrationError,
} from './supabaseRegistrations.ts';
import type {
  CertificateStatus,
  CertificateTemplate,
  EventBudgetSummary,
  EventItem,
  EventStatus,
  LostFoundStatus,
  LostFoundType,
  NetworkingVisibility,
} from '../types.ts';

export function isSupabaseError(error: unknown): error is SupabaseRegistrationError {
  return error instanceof SupabaseRegistrationError;
}

export async function verifySupabaseEventOwnership(
  userJwt: string,
  eventId: string,
  organiserId: string,
): Promise<EventItem | null> {
  if (!isUuid(eventId)) return null;
  const event = await fetchSingleEventFromSupabase(eventId, userJwt);
  if (!event || event.organiserId !== organiserId) return null;
  return event;
}

export async function fetchSupabaseNoShowStats(userJwt: string, eventId: string, organiserId: string) {
  const [eventRegs, organiserEvents, allOrgRegs] = await Promise.all([
    fetchEventRegistrationsForOrganiserFromSupabase(userJwt, eventId).catch(() => []),
    fetchOrganiserEventsFromSupabase(userJwt, organiserId).catch(() => []),
    fetchAllOrganiserRegistrationsFromSupabase(userJwt, organiserId).catch(() => []),
  ]);

  let confirmed = 0;
  let waitlisted = 0;
  let checkedIn = 0;
  let cancelled = 0;
  for (const r of eventRegs) {
    if (r.status === 'confirmed') {
      confirmed += 1;
      if (r.checkedIn) checkedIn += 1;
    } else if (r.status === 'waitlisted') {
      waitlisted += 1;
    } else if (r.status === 'cancelled') {
      cancelled += 1;
    }
  }

  const nowMs = Date.now();
  const pastEventIds = new Set(
    organiserEvents
      .filter((e) => e.id !== eventId && (e.status === 'completed' || new Date(e.eventDate).getTime() < nowMs))
      .map((e) => e.id),
  );

  const histByEvent = new Map<string, { confirmed: number; checked_in: number }>();
  for (const r of allOrgRegs) {
    if (!pastEventIds.has(r.eventId) || r.status !== 'confirmed') continue;
    const entry = histByEvent.get(r.eventId) || { confirmed: 0, checked_in: 0 };
    entry.confirmed += 1;
    if (r.checkedIn) entry.checked_in += 1;
    histByEvent.set(r.eventId, entry);
  }

  const usableHistory = Array.from(histByEvent.values()).filter((h) => h.confirmed > 0);
  return { confirmed, waitlisted, checkedIn, cancelled, usableHistory };
}

// ============================================================================
// Networking in Supabase PostgreSQL
// ============================================================================

interface SupaNetworkingProfileRow {
  user_id: string;
  full_name: string;
  opted_in: boolean;
  visibility: NetworkingVisibility;
  headline: string;
  bio: string;
  interests: string[] | string;
  company: string;
  role_title: string;
  updated_at: string;
}

function parseInterests(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === 'string');
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string');
    } catch {
      return [];
    }
  }
  return [];
}

export async function getNetworkingProfileSupabase(userJwt: string, userId: string, fullName: string) {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_networking_profiles?select=*&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
    { method: 'GET', userJwt },
  );
  if (!res.ok) {
    const err = classifyStoreError(res.status, res.data);
    if (err.code === 'MIGRATION_REQUIRED') {
      return {
        userId,
        fullName,
        optedIn: false,
        visibility: 'event_attendees' as NetworkingVisibility,
        headline: '',
        bio: '',
        interests: [] as string[],
        company: '',
        roleTitle: '',
        updatedAt: new Date().toISOString(),
      };
    }
    throw err;
  }
  const row = Array.isArray(res.data) ? (res.data[0] as SupaNetworkingProfileRow | undefined) : undefined;
  return {
    userId,
    fullName: row?.full_name || fullName,
    optedIn: Boolean(row?.opted_in),
    visibility: row?.visibility || ('event_attendees' as NetworkingVisibility),
    headline: row?.headline || '',
    bio: row?.bio || '',
    interests: parseInterests(row?.interests),
    company: row?.company || '',
    roleTitle: row?.role_title || '',
    updatedAt: row?.updated_at || new Date().toISOString(),
  };
}

export async function upsertNetworkingProfileSupabase(
  userJwt: string,
  params: {
    userId: string;
    fullName: string;
    optedIn: boolean;
    visibility: NetworkingVisibility;
    headline: string;
    bio: string;
    interests: string[];
    company: string;
    roleTitle: string;
  },
) {
  const res = await supabasePgRequest('/rest/v1/persistent_networking_profiles?on_conflict=user_id', {
    method: 'POST',
    userJwt,
    extraHeaders: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: {
      user_id: params.userId,
      full_name: params.fullName,
      opted_in: params.optedIn,
      visibility: params.visibility,
      headline: params.headline,
      bio: params.bio,
      interests: params.interests,
      company: params.company,
      role_title: params.roleTitle,
      updated_at: new Date().toISOString(),
    },
  });
  if (!res.ok) throw classifyStoreError(res.status, res.data);
  return {
    ...params,
    updatedAt: new Date().toISOString(),
  };
}

export async function discoverNetworkingPeersSupabase(
  userJwt: string,
  userId: string,
  filters: { interest: string; search: string; eventId: string },
  eventTitleLookup: (eventId: string) => string | undefined,
) {
  const myProfile = await getNetworkingProfileSupabase(userJwt, userId, '');
  if (!myProfile.optedIn) {
    return { peers: [], optedIn: false };
  }

  const [profilesRes, connsRes, myRegs] = await Promise.all([
    supabasePgRequest(
      `/rest/v1/persistent_networking_profiles?select=*&user_id=neq.${encodeURIComponent(userId)}&opted_in=eq.true&visibility=neq.hidden&order=updated_at.desc`,
      { method: 'GET', userJwt },
    ),
    supabasePgRequest('/rest/v1/persistent_networking_connections?select=*&order=created_at.desc', {
      method: 'GET',
      userJwt,
    }),
    fetchMyRegistrationsFromSupabase(userJwt, userId).catch(() => []),
  ]);

  if (!profilesRes.ok) {
    const err = classifyStoreError(profilesRes.status, profilesRes.data);
    if (err.code === 'MIGRATION_REQUIRED') return { peers: [], optedIn: true };
    throw err;
  }

  const myActiveEvents = new Map<string, string>();
  for (const r of myRegs) {
    if (r.status === 'confirmed' || r.status === 'waitlisted') {
      myActiveEvents.set(r.eventId, eventTitleLookup(r.eventId) || 'Shared Event');
    }
  }

  const connMap = new Map<string, { id: string; status: 'pending_sent' | 'pending_received' | 'accepted' | 'declined' }>();
  const conns = Array.isArray(connsRes.data)
    ? (connsRes.data as { id: string; requester_id: string; recipient_id: string; status: string }[])
    : [];
  for (const c of conns) {
    const otherId = c.requester_id === userId ? c.recipient_id : c.requester_id;
    if (c.status === 'accepted') connMap.set(otherId, { id: c.id, status: 'accepted' });
    else if (c.status === 'declined') connMap.set(otherId, { id: c.id, status: 'declined' });
    else connMap.set(otherId, { id: c.id, status: c.requester_id === userId ? 'pending_sent' : 'pending_received' });
  }

  const rows = Array.isArray(profilesRes.data) ? (profilesRes.data as SupaNetworkingProfileRow[]) : [];
  const peers = [];
  for (const r of rows) {
    const interests = parseInterests(r.interests);
    if (filters.interest && !interests.some((i) => i.toLowerCase().includes(filters.interest))) continue;
    if (filters.search) {
      const hay = `${r.full_name} ${r.headline} ${r.company} ${r.role_title} ${interests.join(' ')}`.toLowerCase();
      if (!hay.includes(filters.search)) continue;
    }
    const conn = connMap.get(r.user_id);
    const sharedEvents =
      r.visibility === 'event_attendees'
        ? Array.from(myActiveEvents.entries()).map(([id, title]) => ({ id, title }))
        : [];
    if (filters.eventId && !myActiveEvents.has(filters.eventId)) continue;

    peers.push({
      userId: r.user_id,
      fullName: r.full_name || 'Verified Attendee',
      headline: r.headline || '',
      bio: r.bio || '',
      interests,
      company: r.company || '',
      roleTitle: r.role_title || '',
      isDemo: false,
      sharedEvents,
      connectionStatus: conn?.status || 'none',
      connectionId: conn?.id,
    });
  }

  return { peers, optedIn: true };
}

export async function getNetworkingConnectionsSupabase(
  userJwt: string,
  userId: string,
  eventTitleLookup: (eventId: string) => string | undefined,
) {
  const res = await supabasePgRequest('/rest/v1/persistent_networking_connections?select=*&order=created_at.desc', {
    method: 'GET',
    userJwt,
  });
  if (!res.ok) {
    const err = classifyStoreError(res.status, res.data);
    if (err.code === 'MIGRATION_REQUIRED') return [];
    throw err;
  }
  const rows = Array.isArray(res.data)
    ? (res.data as {
        id: string;
        requester_id: string;
        requester_name: string;
        recipient_id: string;
        recipient_name: string;
        event_id: string | null;
        message: string;
        status: 'pending' | 'accepted' | 'declined';
        created_at: string;
      }[])
    : [];

  return rows.map((c) => {
    const sent = c.requester_id === userId;
    return {
      id: c.id,
      requesterId: c.requester_id,
      recipientId: c.recipient_id,
      otherUserId: sent ? c.recipient_id : c.requester_id,
      otherUserName: sent ? c.recipient_name || 'Attendee' : c.requester_name || 'Attendee',
      otherUserHeadline: '',
      eventId: c.event_id,
      eventTitle: c.event_id ? eventTitleLookup(c.event_id) || null : null,
      message: c.message,
      status: c.status,
      direction: sent ? ('sent' as const) : ('received' as const),
      createdAt: c.created_at,
    };
  });
}

export async function createNetworkingConnectionSupabase(
  userJwt: string,
  params: {
    requesterId: string;
    requesterName: string;
    recipientId: string;
    eventId: string | null;
    message: string;
  },
) {
  let recipientName = 'Attendee';
  const targetRes = await supabasePgRequest(
    `/rest/v1/persistent_networking_profiles?select=full_name,opted_in,visibility&user_id=eq.${encodeURIComponent(params.recipientId)}&limit=1`,
    { method: 'GET', userJwt },
  );
  if (targetRes.ok && Array.isArray(targetRes.data) && targetRes.data[0]) {
    const target = targetRes.data[0] as { full_name: string; opted_in: boolean; visibility: string };
    if (!target.opted_in || target.visibility === 'hidden') {
      throw new SupabaseRegistrationError('Attendee is not currently accepting networking requests.', 404, 'NOT_AVAILABLE');
    }
    recipientName = target.full_name || 'Attendee';
  }

  const res = await supabasePgRequest('/rest/v1/persistent_networking_connections', {
    method: 'POST',
    userJwt,
    extraHeaders: { Prefer: 'return=representation' },
    body: {
      requester_id: params.requesterId,
      requester_name: params.requesterName,
      recipient_id: params.recipientId,
      recipient_name: recipientName,
      event_id: params.eventId,
      message: params.message,
      status: 'pending',
    },
  });
  if (!res.ok) throw classifyStoreError(res.status, res.data);
  const created = (Array.isArray(res.data) ? res.data[0] : res.data) as { id: string };
  return { id: created.id, status: 'pending' as const };
}

export async function updateNetworkingConnectionSupabase(
  userJwt: string,
  connectionId: string,
  userId: string,
  status: 'accepted' | 'declined',
) {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_networking_connections?id=eq.${encodeURIComponent(connectionId)}&recipient_id=eq.${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      userJwt,
      extraHeaders: { Prefer: 'return=representation' },
      body: { status },
    },
  );
  if (!res.ok) throw classifyStoreError(res.status, res.data);
  const updated = Array.isArray(res.data) ? res.data[0] : res.data;
  if (!updated) throw new SupabaseRegistrationError('Connection request not found.', 404, 'NOT_FOUND');
  return { ok: true, status };
}

export async function getNetworkingBlocksSupabase(userJwt: string, userId: string) {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_networking_blocks?select=blocked_id,created_at&blocker_id=eq.${encodeURIComponent(userId)}&order=created_at.desc`,
    { method: 'GET', userJwt },
  );
  if (!res.ok) {
    const err = classifyStoreError(res.status, res.data);
    if (err.code === 'MIGRATION_REQUIRED') return [];
    throw err;
  }
  const rows = Array.isArray(res.data) ? (res.data as { blocked_id: string; created_at: string }[]) : [];
  return rows.map((r) => ({ userId: r.blocked_id, fullName: 'Blocked User', createdAt: r.created_at }));
}

export async function blockNetworkingUserSupabase(userJwt: string, userId: string, targetId: string) {
  const res = await supabasePgRequest('/rest/v1/persistent_networking_blocks?on_conflict=blocker_id,blocked_id', {
    method: 'POST',
    userJwt,
    extraHeaders: { Prefer: 'resolution=ignore-duplicates' },
    body: { blocker_id: userId, blocked_id: targetId },
  });
  if (!res.ok) throw classifyStoreError(res.status, res.data);

  // Remove any connections between the users
  await supabasePgRequest(
    `/rest/v1/persistent_networking_connections?requester_id=eq.${encodeURIComponent(userId)}&recipient_id=eq.${encodeURIComponent(targetId)}`,
    { method: 'DELETE', userJwt },
  ).catch(() => undefined);
  await supabasePgRequest(
    `/rest/v1/persistent_networking_connections?requester_id=eq.${encodeURIComponent(targetId)}&recipient_id=eq.${encodeURIComponent(userId)}`,
    { method: 'DELETE', userJwt },
  ).catch(() => undefined);
}

export async function unblockNetworkingUserSupabase(userJwt: string, userId: string, targetId: string) {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_networking_blocks?blocker_id=eq.${encodeURIComponent(userId)}&blocked_id=eq.${encodeURIComponent(targetId)}`,
    { method: 'DELETE', userJwt },
  );
  if (!res.ok) throw classifyStoreError(res.status, res.data);
}

export async function reportNetworkingUserSupabase(
  userJwt: string,
  params: { reporterId: string; targetId: string; reason: string; details: string; alsoBlock: boolean },
) {
  const res = await supabasePgRequest('/rest/v1/persistent_networking_reports', {
    method: 'POST',
    userJwt,
    body: {
      reporter_id: params.reporterId,
      reported_id: params.targetId,
      reason: params.reason,
      details: params.details,
    },
  });
  if (!res.ok) throw classifyStoreError(res.status, res.data);
  if (params.alsoBlock) {
    await blockNetworkingUserSupabase(userJwt, params.reporterId, params.targetId);
  }
}

// ============================================================================
// Post-Event Feedback & Impact Reports in Supabase PostgreSQL
// ============================================================================

interface SupaFeedbackRow {
  id: string;
  event_id: string;
  organiser_id: string;
  participant_id: string;
  participant_name: string;
  rating: number;
  content_rating: number;
  organisation_rating: number;
  comment: string;
  would_recommend: boolean;
  created_at: string;
}

export async function getParticipantFeedbackSupabase(
  userJwt: string,
  participantId: string,
  eventTitleLookup: (eventId: string) => string | undefined,
) {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_event_feedback?select=*&participant_id=eq.${encodeURIComponent(participantId)}&order=created_at.desc`,
    { method: 'GET', userJwt },
  );
  if (!res.ok) {
    const err = classifyStoreError(res.status, res.data);
    if (err.code === 'MIGRATION_REQUIRED') return [];
    throw err;
  }
  const rows = Array.isArray(res.data) ? (res.data as SupaFeedbackRow[]) : [];
  return rows.map((f) => ({
    id: f.id,
    eventId: f.event_id,
    eventTitle: eventTitleLookup(f.event_id) || 'Event',
    participantId: f.participant_id,
    rating: f.rating,
    contentRating: f.content_rating,
    organisationRating: f.organisation_rating,
    comment: f.comment,
    wouldRecommend: Boolean(f.would_recommend),
    createdAt: f.created_at,
  }));
}

export async function submitEventFeedbackSupabase(
  userJwt: string,
  params: {
    eventId: string;
    organiserId: string;
    eventStatus: EventStatus;
    eventDate: string;
    participantId: string;
    participantName: string;
    rating: number;
    contentRating: number;
    organisationRating: number;
    comment: string;
    wouldRecommend: boolean;
  },
) {
  const regs = await fetchMyRegistrationsFromSupabase(userJwt, params.participantId);
  const reg = regs.find((r) => r.eventId === params.eventId);
  if (!reg || reg.status !== 'confirmed') {
    throw new SupabaseRegistrationError('Only confirmed participants can submit event feedback.', 403, 'FORBIDDEN');
  }
  const eventStartedOrCompleted =
    params.eventStatus === 'completed' || new Date(params.eventDate).getTime() <= Date.now() || Boolean(reg.checkedIn);
  if (!eventStartedOrCompleted) {
    throw new SupabaseRegistrationError(
      'Feedback opens after you check in or once the event concludes.',
      400,
      'FEEDBACK_NOT_OPEN',
    );
  }

  const res = await supabasePgRequest('/rest/v1/persistent_event_feedback?on_conflict=event_id,participant_id', {
    method: 'POST',
    userJwt,
    extraHeaders: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: {
      event_id: params.eventId,
      organiser_id: params.organiserId,
      participant_id: params.participantId,
      participant_name: params.participantName,
      rating: params.rating,
      content_rating: params.contentRating,
      organisation_rating: params.organisationRating,
      comment: params.comment,
      would_recommend: params.wouldRecommend,
    },
  });
  if (!res.ok) throw classifyStoreError(res.status, res.data);
}

export async function fetchOrganiserImpactDataSupabase(userJwt: string, eventId: string) {
  const [regs, fbRes, annRes, certRes] = await Promise.all([
    fetchEventRegistrationsForOrganiserFromSupabase(userJwt, eventId).catch(() => []),
    supabasePgRequest(
      `/rest/v1/persistent_event_feedback?select=*&event_id=eq.${encodeURIComponent(eventId)}&order=created_at.desc`,
      { method: 'GET', userJwt },
    ).catch(() => ({ ok: false, status: 500, data: [] })),
    supabasePgRequest(
      `/rest/v1/persistent_announcements?select=id&event_id=eq.${encodeURIComponent(eventId)}`,
      { method: 'GET', userJwt },
    ).catch(() => ({ ok: false, status: 500, data: [] })),
    supabasePgRequest(
      `/rest/v1/persistent_certificates?select=id&event_id=eq.${encodeURIComponent(eventId)}&status=eq.active`,
      { method: 'GET', userJwt },
    ).catch(() => ({ ok: false, status: 500, data: [] })),
  ]);

  let confirmed = 0;
  let waitlisted = 0;
  let checkedIn = 0;
  for (const r of regs) {
    if (r.status === 'confirmed') {
      confirmed += 1;
      if (r.checkedIn) checkedIn += 1;
    } else if (r.status === 'waitlisted') {
      waitlisted += 1;
    }
  }

  const feedbackRows = fbRes.ok && Array.isArray(fbRes.data) ? (fbRes.data as SupaFeedbackRow[]) : [];
  const announcementsPublished = annRes.ok && Array.isArray(annRes.data) ? annRes.data.length : 0;
  const certificatesIssued = certRes.ok && Array.isArray(certRes.data) ? certRes.data.length : 0;

  return { confirmed, waitlisted, checkedIn, feedbackRows, announcementsPublished, certificatesIssued };
}

// ============================================================================
// Personalised Agenda Bookmarks in Supabase PostgreSQL
// ============================================================================

export async function getBookmarksSupabase(userJwt: string, userId: string) {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_schedule_bookmarks?select=*&user_id=eq.${encodeURIComponent(userId)}&order=created_at.asc`,
    { method: 'GET', userJwt },
  );
  if (!res.ok) {
    const err = classifyStoreError(res.status, res.data);
    if (err.code === 'MIGRATION_REQUIRED') return [];
    throw err;
  }
  return Array.isArray(res.data)
    ? (res.data as {
        id: string;
        user_id: string;
        schedule_id: string;
        event_id: string;
        reminder_minutes: number;
        created_at: string;
      }[])
    : [];
}

export async function addBookmarkSupabase(
  userJwt: string,
  params: { userId: string; scheduleId: string; eventId: string; reminderMinutes: number },
) {
  const res = await supabasePgRequest('/rest/v1/persistent_schedule_bookmarks', {
    method: 'POST',
    userJwt,
    body: {
      user_id: params.userId,
      schedule_id: params.scheduleId,
      event_id: params.eventId,
      reminder_minutes: params.reminderMinutes,
    },
  });
  if (!res.ok) throw classifyStoreError(res.status, res.data);
}

export async function updateBookmarkReminderSupabase(
  userJwt: string,
  userId: string,
  scheduleId: string,
  reminderMinutes: number,
) {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_schedule_bookmarks?user_id=eq.${encodeURIComponent(userId)}&schedule_id=eq.${encodeURIComponent(scheduleId)}`,
    { method: 'PATCH', userJwt, body: { reminder_minutes: reminderMinutes } },
  );
  if (!res.ok) throw classifyStoreError(res.status, res.data);
}

export async function deleteBookmarkSupabase(userJwt: string, userId: string, scheduleId: string) {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_schedule_bookmarks?user_id=eq.${encodeURIComponent(userId)}&schedule_id=eq.${encodeURIComponent(scheduleId)}`,
    { method: 'DELETE', userJwt },
  );
  if (!res.ok) throw classifyStoreError(res.status, res.data);
}

// ============================================================================
// Lost & Found in Supabase PostgreSQL
// ============================================================================

interface SupaLostFoundRow {
  id: string;
  event_id: string;
  organiser_id: string;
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
}

export async function listLostFoundSupabase(
  userJwt: string,
  userId: string,
  eventId: string,
  eventTitleLookup: (eventId: string) => string | undefined,
  mode: 'participant' | 'organiser',
) {
  const queryParts = ['select=*', 'order=created_at.desc'];
  if (eventId && eventId !== 'all') {
    queryParts.push(`event_id=eq.${encodeURIComponent(eventId)}`);
  }
  if (mode === 'organiser') {
    queryParts.push(`organiser_id=eq.${encodeURIComponent(userId)}`);
  }

  const res = await supabasePgRequest(`/rest/v1/persistent_lost_found_items?${queryParts.join('&')}`, {
    method: 'GET',
    userJwt,
  });
  if (!res.ok) {
    const err = classifyStoreError(res.status, res.data);
    if (err.code === 'MIGRATION_REQUIRED') return [];
    throw err;
  }

  const rows = Array.isArray(res.data) ? (res.data as SupaLostFoundRow[]) : [];
  return rows.map((r) => ({
    id: r.id,
    eventId: r.event_id,
    eventTitle: eventTitleLookup(r.event_id) || 'Event',
    reporterId: r.reporter_id,
    reporterName:
      mode === 'organiser' || r.reporter_id === userId
        ? r.reporter_name || 'Attendee'
        : `${(r.reporter_name || 'Attendee').split(' ')[0]} (Verified Attendee)`,
    reportType: r.report_type,
    itemName: r.item_name,
    description: r.description,
    locationHint: r.location_hint,
    photoUrl: r.photo_url,
    ...(mode === 'organiser' ? { contactNote: r.contact_note } : {}),
    status: r.status,
    moderationNote: r.moderation_note,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export async function createLostFoundSupabase(
  userJwt: string,
  params: {
    eventId: string;
    organiserId: string;
    reporterId: string;
    reporterName: string;
    reportType: LostFoundType;
    itemName: string;
    description: string;
    locationHint: string;
    photoUrl: string | null;
    contactNote: string;
  },
) {
  const res = await supabasePgRequest('/rest/v1/persistent_lost_found_items', {
    method: 'POST',
    userJwt,
    extraHeaders: { Prefer: 'return=representation' },
    body: {
      event_id: params.eventId,
      organiser_id: params.organiserId,
      reporter_id: params.reporterId,
      reporter_name: params.reporterName,
      report_type: params.reportType,
      item_name: params.itemName,
      description: params.description,
      location_hint: params.locationHint,
      photo_url: params.photoUrl,
      contact_note: params.contactNote,
      status: 'pending',
    },
  });
  if (!res.ok) throw classifyStoreError(res.status, res.data);
  const created = (Array.isArray(res.data) ? res.data[0] : res.data) as { id: string };
  return { id: created.id, status: 'pending' as const };
}

export async function moderateLostFoundSupabase(
  userJwt: string,
  itemId: string,
  organiserId: string,
  nextStatus: LostFoundStatus,
  moderationNote: string,
) {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_lost_found_items?id=eq.${encodeURIComponent(itemId)}&organiser_id=eq.${encodeURIComponent(organiserId)}`,
    {
      method: 'PATCH',
      userJwt,
      extraHeaders: { Prefer: 'return=representation' },
      body: {
        status: nextStatus,
        moderation_note: moderationNote,
        moderated_by: organiserId,
        updated_at: new Date().toISOString(),
      },
    },
  );
  if (!res.ok) throw classifyStoreError(res.status, res.data);
  const updated = Array.isArray(res.data) ? res.data[0] : res.data;
  if (!updated) throw new SupabaseRegistrationError('Report not found or access denied.', 404, 'NOT_FOUND');
  return { ok: true, status: nextStatus };
}

// ============================================================================
// Event Budget & Expenses in Supabase PostgreSQL
// ============================================================================

export async function getEventBudgetSupabase(
  userJwt: string,
  eventId: string,
  eventTitle: string,
): Promise<EventBudgetSummary> {
  const [budgetRes, expRes] = await Promise.all([
    supabasePgRequest(`/rest/v1/persistent_event_budgets?select=*&event_id=eq.${encodeURIComponent(eventId)}&limit=1`, {
      method: 'GET',
      userJwt,
    }),
    supabasePgRequest(
      `/rest/v1/persistent_event_expenses?select=*&event_id=eq.${encodeURIComponent(eventId)}&order=expense_date.desc,created_at.desc`,
      { method: 'GET', userJwt },
    ),
  ]);

  if (!budgetRes.ok) {
    const err = classifyStoreError(budgetRes.status, budgetRes.data);
    if (err.code !== 'MIGRATION_REQUIRED') throw err;
  }

  const budgetRow =
    budgetRes.ok && Array.isArray(budgetRes.data)
      ? (budgetRes.data[0] as { planned_budget: number; currency: string; notes: string } | undefined)
      : undefined;
  const expenseRows =
    expRes.ok && Array.isArray(expRes.data)
      ? (expRes.data as {
          id: string;
          event_id: string;
          category: string;
          description: string;
          amount: number;
          expense_date: string;
          vendor: string;
          created_at: string;
        }[])
      : [];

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

  return {
    eventId,
    eventTitle,
    plannedBudget,
    currency: budgetRow?.currency || 'INR',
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
}

export async function upsertEventBudgetSupabase(
  userJwt: string,
  params: { eventId: string; organiserId: string; plannedBudget: number; currency: string; notes: string },
) {
  const res = await supabasePgRequest('/rest/v1/persistent_event_budgets?on_conflict=event_id', {
    method: 'POST',
    userJwt,
    extraHeaders: { Prefer: 'resolution=merge-duplicates' },
    body: {
      event_id: params.eventId,
      organiser_id: params.organiserId,
      planned_budget: Math.round(params.plannedBudget * 100) / 100,
      currency: params.currency,
      notes: params.notes,
      updated_at: new Date().toISOString(),
    },
  });
  if (!res.ok) throw classifyStoreError(res.status, res.data);
}

export async function addEventExpenseSupabase(
  userJwt: string,
  params: {
    eventId: string;
    organiserId: string;
    category: string;
    description: string;
    amount: number;
    expenseDate: string;
    vendor: string;
  },
) {
  const res = await supabasePgRequest('/rest/v1/persistent_event_expenses', {
    method: 'POST',
    userJwt,
    extraHeaders: { Prefer: 'return=representation' },
    body: {
      event_id: params.eventId,
      organiser_id: params.organiserId,
      category: params.category,
      description: params.description,
      amount: Math.round(params.amount * 100) / 100,
      expense_date: params.expenseDate,
      vendor: params.vendor,
      created_by: params.organiserId,
    },
  });
  if (!res.ok) throw classifyStoreError(res.status, res.data);
  const created = (Array.isArray(res.data) ? res.data[0] : res.data) as { id: string };
  return { id: created.id };
}

export async function deleteEventExpenseSupabase(
  userJwt: string,
  eventId: string,
  expenseId: string,
  organiserId: string,
) {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_event_expenses?id=eq.${encodeURIComponent(expenseId)}&event_id=eq.${encodeURIComponent(eventId)}&organiser_id=eq.${encodeURIComponent(organiserId)}`,
    { method: 'DELETE', userJwt },
  );
  if (!res.ok) throw classifyStoreError(res.status, res.data);
}

// ============================================================================
// Organiser Digital Certificates in Supabase PostgreSQL
// ============================================================================

interface SupaCertRow {
  id: string;
  registration_id: string;
  certificate_code: string;
  template: CertificateTemplate;
  status: CertificateStatus;
  issued_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
}

export async function listOrganiserCertificatesSupabase(userJwt: string, eventId: string) {
  const [regs, certRes] = await Promise.all([
    fetchEventRegistrationsForOrganiserFromSupabase(userJwt, eventId),
    supabasePgRequest(`/rest/v1/persistent_certificates?select=*&event_id=eq.${encodeURIComponent(eventId)}`, {
      method: 'GET',
      userJwt,
    }),
  ]);
  const certs = certRes.ok && Array.isArray(certRes.data) ? (certRes.data as SupaCertRow[]) : [];
  const certByReg = new Map(certs.map((c) => [c.registration_id, c]));

  return regs
    .filter((r) => r.status === 'confirmed')
    .sort((a, b) => Number(b.checkedIn) - Number(a.checkedIn) || (a.participantName || '').localeCompare(b.participantName || ''))
    .map((r) => {
      const c = certByReg.get(r.id);
      return {
        registrationId: r.id,
        participantId: r.participantId,
        participantName: r.participantName || 'Verified Attendee',
        participantEmail: r.participantEmail || '',
        registrationCode: r.registrationCode,
        checkedIn: Boolean(r.checkedIn),
        checkedInAt: r.checkedInAt,
        certificate: c
          ? {
              id: c.id,
              certificateCode: c.certificate_code,
              template: c.template || 'classic',
              status: c.status || 'active',
              issuedAt: c.issued_at,
              revokedAt: c.revoked_at,
              revokedReason: c.revoked_reason,
            }
          : null,
      };
    });
}

export async function issueOrganiserCertificateSupabase(
  userJwt: string,
  event: EventItem,
  organiserId: string,
  registrationId: string,
  template: CertificateTemplate,
) {
  const regs = await fetchEventRegistrationsForOrganiserFromSupabase(userJwt, event.id);
  const reg = regs.find((r) => r.id === registrationId);
  if (!reg) {
    throw new SupabaseRegistrationError('Registration not found for this event.', 404, 'NOT_FOUND');
  }
  if (reg.status !== 'confirmed' || !reg.checkedIn) {
    throw new SupabaseRegistrationError(
      'Certificates can only be issued to confirmed attendees who checked in.',
      400,
      'NOT_ELIGIBLE',
    );
  }

  const existingRes = await supabasePgRequest(
    `/rest/v1/persistent_certificates?select=id,certificate_code&registration_id=eq.${encodeURIComponent(reg.id)}&limit=1`,
    { method: 'GET', userJwt },
  );
  const existing =
    existingRes.ok && Array.isArray(existingRes.data)
      ? (existingRes.data[0] as { id: string; certificate_code: string } | undefined)
      : undefined;

  if (existing) {
    const upd = await supabasePgRequest(`/rest/v1/persistent_certificates?id=eq.${encodeURIComponent(existing.id)}`, {
      method: 'PATCH',
      userJwt,
      body: {
        status: 'active',
        template,
        issued_by: organiserId,
        revoked_at: null,
        revoked_reason: null,
      },
    });
    if (!upd.ok) throw classifyStoreError(upd.status, upd.data);
    return { ok: true, certificateCode: existing.certificate_code, template, status: 'active' as const };
  }

  const certCode = generateCertificateCode();
  const ins = await supabasePgRequest('/rest/v1/persistent_certificates', {
    method: 'POST',
    userJwt,
    body: {
      registration_id: reg.id,
      event_id: event.id,
      organiser_id: organiserId,
      participant_id: reg.participantId,
      participant_name: reg.participantName || 'Verified Attendee',
      event_title: event.title,
      event_date: event.eventDate,
      venue: event.venue,
      organiser_name: event.organiserName,
      organiser_organization: event.organiserOrganization,
      certificate_code: certCode,
      template,
      status: 'active',
      issued_by: organiserId,
    },
  });
  if (!ins.ok) throw classifyStoreError(ins.status, ins.data);
  return { ok: true, certificateCode: certCode, template, status: 'active' as const };
}

export async function revokeOrganiserCertificateSupabase(
  userJwt: string,
  certId: string,
  organiserId: string,
  reason: string,
) {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_certificates?id=eq.${encodeURIComponent(certId)}&organiser_id=eq.${encodeURIComponent(organiserId)}`,
    {
      method: 'PATCH',
      userJwt,
      extraHeaders: { Prefer: 'return=representation' },
      body: {
        status: 'revoked',
        revoked_at: new Date().toISOString(),
        revoked_reason: reason,
      },
    },
  );
  if (!res.ok) throw classifyStoreError(res.status, res.data);
  const updated = Array.isArray(res.data) ? res.data[0] : res.data;
  if (!updated) throw new SupabaseRegistrationError('Certificate not found or access denied.', 404, 'NOT_FOUND');
  return { ok: true, status: 'revoked' as const };
}

export async function updateEventCertificateTemplateSupabase(
  userJwt: string,
  eventId: string,
  organiserId: string,
  template: CertificateTemplate,
) {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_certificates?event_id=eq.${encodeURIComponent(eventId)}&organiser_id=eq.${encodeURIComponent(organiserId)}`,
    {
      method: 'PATCH',
      userJwt,
      body: { template },
    },
  );
  if (!res.ok) throw classifyStoreError(res.status, res.data);
  return { ok: true, template };
}

export async function fetchAllPublicEventsMapSupabase(userJwt?: string): Promise<Map<string, EventItem>> {
  const events = await fetchPublishedEventsFromSupabase(userJwt).catch(() => []);
  return new Map(events.map((e) => [e.id, e]));
}
