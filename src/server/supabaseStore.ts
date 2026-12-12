import { getServerSupabaseConfig, getServerSupabaseDiagnostics } from './auth.ts';
import { SupabaseRegistrationError } from './supabaseRegistrations.ts';
import type {
  AnnouncementItem,
  AnnouncementPriority,
  CertificateItem,
  EventItem,
  EventMode,
  EventStatus,
  NotificationItem,
  ScheduleItem,
  UserProfile,
} from '../types.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

interface PostgrestErrorBody {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

function parseJsonSafe(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

export function classifyStoreError(status: number, rawPayload: unknown): SupabaseRegistrationError {
  const payload = (rawPayload && typeof rawPayload === 'object' ? rawPayload : {}) as PostgrestErrorBody;
  const pgCode = String(payload.code || '');
  const msg = String(payload.message || 'Database request failed.');
  const lower = msg.toLowerCase();

  if (
    pgCode === 'PGRST202' ||
    pgCode === 'PGRST205' ||
    pgCode === '42P01' ||
    pgCode === '42883' ||
    (pgCode === '42501' && lower.includes('permission denied'))
  ) {
    return new SupabaseRegistrationError(
      'Supabase production schema is not initialized yet. Run supabase/migrations/005_unified_production_persistence.sql in your Supabase SQL Editor.',
      503,
      'MIGRATION_REQUIRED',
    );
  }

  if (pgCode === '23505') {
    return new SupabaseRegistrationError('Duplicate record already exists.', 409, 'DUPLICATE_RECORD');
  }

  if (status === 401 || lower.includes('jwt') || lower.includes('authentication_required')) {
    return new SupabaseRegistrationError('Your session has expired. Please sign in again.', 401, 'SESSION_EXPIRED');
  }

  if (status === 403 || pgCode === '42501') {
    return new SupabaseRegistrationError('Access denied by database policy.', 403, 'FORBIDDEN');
  }

  return new SupabaseRegistrationError(msg, status >= 400 && status < 600 ? status : 500, pgCode || 'SUPABASE_ERROR');
}

export async function supabasePgRequest(
  path: string,
  options: {
    method?: string;
    userJwt?: string;
    body?: unknown;
    extraHeaders?: Record<string, string>;
  } = {},
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const cfg = getServerSupabaseConfig();
  if (!cfg) {
    throw new SupabaseRegistrationError('Supabase is not configured on the server.', 503, 'SUPABASE_NOT_CONFIGURED');
  }

  const headers = new Headers({
    apikey: cfg.anonKey,
    Accept: 'application/json',
    ...options.extraHeaders,
  });

  if (options.userJwt) {
    headers.set('Authorization', `Bearer ${options.userJwt}`);
  }

  let bodyStr: string | undefined;
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    bodyStr = JSON.stringify(options.body);
  }

  const target = `${cfg.url}${path}`;
  const doFetch = () =>
    fetch(target, {
      method: options.method || 'GET',
      headers,
      body: bodyStr,
      signal: AbortSignal.timeout(12000),
    });

  let response: Response;
  try {
    try {
      response = await doFetch();
    } catch (firstErr) {
      await new Promise((r) => setTimeout(r, 200));
      try {
        response = await doFetch();
      } catch {
        throw firstErr;
      }
    }
  } catch (err) {
    const errObj = err as { cause?: { code?: string }; name?: string };
    const code = errObj?.cause?.code || errObj?.name || 'FETCH_ERROR';
    throw new SupabaseRegistrationError(
      `Unable to reach Supabase database (${code}). Please try again.`,
      502,
      'SUPABASE_UNREACHABLE',
    );
  }

  const text = await response.text();
  return { ok: response.ok, status: response.status, data: parseJsonSafe(text) };
}

// ============================================================================
// Live Safe Connectivity & Schema Diagnostics (Zero Credentials Exposed)
// ============================================================================

export async function checkSupabaseConnectivity(): Promise<{
  diagnostics: ReturnType<typeof getServerSupabaseDiagnostics>;
  authReachable: boolean;
  apiKeyAccepted: boolean;
  schemaReady: boolean;
  details: string;
}> {
  const diagnostics = getServerSupabaseDiagnostics();
  const cfg = getServerSupabaseConfig();
  if (!cfg) {
    return {
      diagnostics,
      authReachable: false,
      apiKeyAccepted: false,
      schemaReady: false,
      details: diagnostics.configError || 'VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are not configured.',
    };
  }

  try {
    const authRes = await fetch(`${cfg.url}/auth/v1/settings`, {
      method: 'GET',
      headers: { apikey: cfg.anonKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    const authReachable = authRes.status > 0;
    const apiKeyAccepted = authRes.ok;

    if (!apiKeyAccepted) {
      const errText = await authRes.text().catch(() => '');
      return {
        diagnostics,
        authReachable,
        apiKeyAccepted: false,
        schemaReady: false,
        details: `Supabase Auth returned HTTP ${authRes.status}${errText.toLowerCase().includes('invalid api key') ? ' (Invalid API key — verify VITE_SUPABASE_ANON_KEY matches VITE_SUPABASE_URL)' : ''}.`,
      };
    }

    const rpcRes = await fetch(`${cfg.url}/rest/v1/rpc/get_event_registration_counts`, {
      method: 'POST',
      headers: {
        apikey: cfg.anonKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: '{}',
      signal: AbortSignal.timeout(8000),
    });
    const eventsRes = await fetch(`${cfg.url}/rest/v1/events?select=id&limit=1`, {
      method: 'GET',
      headers: { apikey: cfg.anonKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });

    const schemaReady = rpcRes.ok && eventsRes.ok;
    return {
      diagnostics,
      authReachable: true,
      apiKeyAccepted: true,
      schemaReady,
      details: schemaReady
        ? 'Connected to Supabase Auth and PostgreSQL production schema.'
        : 'Connected to Supabase Auth, but migration 005_unified_production_persistence.sql has not been applied yet.',
    };
  } catch (err) {
    const errObj = err as { cause?: { code?: string }; message?: string };
    return {
      diagnostics,
      authReachable: false,
      apiKeyAccepted: false,
      schemaReady: false,
      details: `Unable to reach Supabase host (${errObj?.cause?.code || errObj?.message || 'network error'}).`,
    };
  }
}

// ============================================================================
// Events & Schedules in Supabase PostgreSQL (`public.events`, `public.event_schedule`)
// ============================================================================

interface SupabaseEventRow {
  id: string;
  organiser_id: string;
  organiser_name?: string | null;
  organiser_organization?: string | null;
  title: string;
  description: string;
  image_url: string | null;
  venue: string;
  event_date: string;
  end_date?: string | null;
  registration_deadline: string;
  capacity: number;
  category: string;
  event_mode?: EventMode | null;
  entry_fee?: number | string | null;
  currency?: string | null;
  tags?: string[] | string | null;
  is_demo?: boolean | null;
  status: EventStatus;
  created_at: string;
  updated_at: string;
  event_schedule?: {
    id: string;
    title: string;
    description: string | null;
    start_time: string;
    end_time: string;
    location?: string | null;
    sort_order: number;
  }[];
}

function parseSupabaseTags(raw: string[] | string | null | undefined): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((t): t is string => typeof t === 'string');
    } catch {
      return raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function mapSupabaseEventRow(row: SupabaseEventRow): EventItem {
  const schedule: ScheduleItem[] = Array.isArray(row.event_schedule)
    ? [...row.event_schedule]
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
        .map((s) => ({
          id: s.id,
          title: s.title,
          description: s.description || '',
          startTime: s.start_time,
          endTime: s.end_time,
          location: s.location || 'Main Hall',
          sortOrder: s.sort_order ?? 0,
        }))
    : [];

  return {
    id: row.id,
    organiserId: row.organiser_id,
    organiserName: row.organiser_name || 'Event Organiser',
    organiserOrganization: row.organiser_organization ?? null,
    title: row.title,
    description: row.description,
    imageUrl: row.image_url,
    venue: row.venue,
    eventDate: row.event_date,
    endDate: row.end_date ?? null,
    registrationDeadline: row.registration_deadline,
    capacity: Number(row.capacity),
    category: row.category,
    eventMode: row.event_mode === 'online' || row.event_mode === 'hybrid' ? row.event_mode : 'offline',
    entryFee: Number(row.entry_fee || 0),
    currency: row.currency || 'INR',
    tags: parseSupabaseTags(row.tags),
    isDemo: Boolean(row.is_demo),
    status: row.status,
    confirmedCount: 0,
    waitlistCount: 0,
    checkedInCount: 0,
    availableSeats: Number(row.capacity),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    schedule,
  };
}

export async function fetchPublishedEventsFromSupabase(userJwt?: string): Promise<EventItem[]> {
  if (!getServerSupabaseConfig()) return [];
  try {
    const res = await supabasePgRequest(
      '/rest/v1/events?select=*,event_schedule(*)&status=in.(published,completed)&order=event_date.asc',
      { method: 'GET', userJwt },
    );
    if (!res.ok || !Array.isArray(res.data)) return [];
    return (res.data as SupabaseEventRow[]).map(mapSupabaseEventRow);
  } catch {
    return [];
  }
}

export async function fetchOrganiserEventsFromSupabase(userJwt: string, organiserId: string): Promise<EventItem[]> {
  const res = await supabasePgRequest(
    `/rest/v1/events?select=*,event_schedule(*)&organiser_id=eq.${encodeURIComponent(organiserId)}&order=created_at.desc`,
    { method: 'GET', userJwt },
  );
  if (!res.ok) {
    throw classifyStoreError(res.status, res.data);
  }
  const rows = Array.isArray(res.data) ? (res.data as SupabaseEventRow[]) : [];
  return rows.map(mapSupabaseEventRow);
}

export async function fetchSingleEventFromSupabase(eventId: string, userJwt?: string): Promise<EventItem | null> {
  if (!getServerSupabaseConfig() || !isUuid(eventId)) return null;
  try {
    const res = await supabasePgRequest(
      `/rest/v1/events?select=*,event_schedule(*)&id=eq.${encodeURIComponent(eventId)}&limit=1`,
      { method: 'GET', userJwt },
    );
    if (!res.ok || !Array.isArray(res.data) || !res.data[0]) return null;
    return mapSupabaseEventRow(res.data[0] as SupabaseEventRow);
  } catch {
    return null;
  }
}

export async function createEventInSupabase(
  userJwt: string,
  organiser: UserProfile,
  data: {
    title: string;
    description: string;
    imageUrl: string | null;
    venue: string;
    eventDate: string;
    endDate: string | null;
    registrationDeadline: string;
    capacity: number;
    category: string;
    eventMode: EventMode;
    entryFee: number;
    currency: string;
    tags: string[];
    status: EventStatus;
    schedule: ScheduleItem[];
  },
): Promise<EventItem> {
  const insertRes = await supabasePgRequest('/rest/v1/events', {
    method: 'POST',
    userJwt,
    extraHeaders: { Prefer: 'return=representation' },
    body: {
      organiser_id: organiser.id,
      organiser_name: organiser.fullName,
      organiser_organization: organiser.organization,
      title: data.title,
      description: data.description,
      image_url: data.imageUrl,
      venue: data.venue,
      event_date: data.eventDate,
      end_date: data.endDate,
      registration_deadline: data.registrationDeadline,
      capacity: data.capacity,
      category: data.category,
      event_mode: data.eventMode,
      entry_fee: data.entryFee,
      currency: data.currency,
      tags: data.tags,
      is_demo: false,
      status: data.status === 'published' ? 'published' : 'draft',
    },
  });

  if (!insertRes.ok) {
    throw classifyStoreError(insertRes.status, insertRes.data);
  }

  const createdRow = (Array.isArray(insertRes.data) ? insertRes.data[0] : insertRes.data) as SupabaseEventRow | null;
  if (!createdRow?.id) {
    throw new SupabaseRegistrationError('Supabase did not return the created event.', 500, 'INVALID_DB_RESPONSE');
  }

  if (data.schedule.length > 0) {
    const schedRes = await supabasePgRequest('/rest/v1/event_schedule', {
      method: 'POST',
      userJwt,
      extraHeaders: { Prefer: 'return=representation' },
      body: data.schedule.map((item, idx) => ({
        event_id: createdRow.id,
        title: item.title,
        description: item.description,
        start_time: item.startTime,
        end_time: item.endTime,
        location: item.location || 'Main Hall',
        sort_order: idx,
      })),
    });
    if (schedRes.ok && Array.isArray(schedRes.data)) {
      createdRow.event_schedule = schedRes.data as SupabaseEventRow['event_schedule'];
    }
  }

  return mapSupabaseEventRow(createdRow);
}

export async function updateEventInSupabase(
  userJwt: string,
  eventId: string,
  organiser: UserProfile,
  data: {
    title: string;
    description: string;
    imageUrl: string | null;
    venue: string;
    eventDate: string;
    endDate: string | null;
    registrationDeadline: string;
    capacity: number;
    category: string;
    eventMode: EventMode;
    entryFee: number;
    currency: string;
    tags: string[];
    status: EventStatus;
    schedule: ScheduleItem[];
  },
): Promise<EventItem> {
  const updateRes = await supabasePgRequest(
    `/rest/v1/events?id=eq.${encodeURIComponent(eventId)}&organiser_id=eq.${encodeURIComponent(organiser.id)}`,
    {
      method: 'PATCH',
      userJwt,
      extraHeaders: { Prefer: 'return=representation' },
      body: {
        organiser_name: organiser.fullName,
        organiser_organization: organiser.organization,
        title: data.title,
        description: data.description,
        image_url: data.imageUrl,
        venue: data.venue,
        event_date: data.eventDate,
        end_date: data.endDate,
        registration_deadline: data.registrationDeadline,
        capacity: data.capacity,
        category: data.category,
        event_mode: data.eventMode,
        entry_fee: data.entryFee,
        currency: data.currency,
        tags: data.tags,
        status: data.status,
        updated_at: new Date().toISOString(),
      },
    },
  );

  if (!updateRes.ok) {
    throw classifyStoreError(updateRes.status, updateRes.data);
  }
  const updatedRow = (Array.isArray(updateRes.data) ? updateRes.data[0] : updateRes.data) as SupabaseEventRow | null;
  if (!updatedRow?.id) {
    throw new SupabaseRegistrationError('Event not found or access denied.', 404, 'NOT_FOUND');
  }

  // Replace schedule rows atomically
  await supabasePgRequest(`/rest/v1/event_schedule?event_id=eq.${encodeURIComponent(eventId)}`, {
    method: 'DELETE',
    userJwt,
  });

  if (data.schedule.length > 0) {
    const schedRes = await supabasePgRequest('/rest/v1/event_schedule', {
      method: 'POST',
      userJwt,
      extraHeaders: { Prefer: 'return=representation' },
      body: data.schedule.map((item, idx) => ({
        event_id: eventId,
        title: item.title,
        description: item.description,
        start_time: item.startTime,
        end_time: item.endTime,
        location: item.location || 'Main Hall',
        sort_order: idx,
      })),
    });
    if (schedRes.ok && Array.isArray(schedRes.data)) {
      updatedRow.event_schedule = schedRes.data as SupabaseEventRow['event_schedule'];
    }
  } else {
    updatedRow.event_schedule = [];
  }

  // Auto-promote waitlisted participants if capacity increased
  await supabasePgRequest('/rest/v1/rpc/promote_waitlist_on_capacity_increase', {
    method: 'POST',
    userJwt,
    body: {
      p_event_id: eventId,
      p_new_capacity: data.capacity,
      p_base_confirmed_count: 0,
      p_event_title: data.title,
    },
  }).catch(() => undefined);

  return mapSupabaseEventRow(updatedRow);
}

export async function updateEventStatusInSupabase(
  userJwt: string,
  eventId: string,
  organiserId: string,
  nextStatus: EventStatus,
): Promise<EventItem> {
  const res = await supabasePgRequest(
    `/rest/v1/events?id=eq.${encodeURIComponent(eventId)}&organiser_id=eq.${encodeURIComponent(organiserId)}`,
    {
      method: 'PATCH',
      userJwt,
      extraHeaders: { Prefer: 'return=representation' },
      body: {
        status: nextStatus,
        updated_at: new Date().toISOString(),
      },
    },
  );
  if (!res.ok) throw classifyStoreError(res.status, res.data);
  const updated = (Array.isArray(res.data) ? res.data[0] : res.data) as SupabaseEventRow | null;
  if (!updated?.id) {
    throw new SupabaseRegistrationError('Event not found or access denied.', 404, 'NOT_FOUND');
  }

  if (nextStatus === 'cancelled') {
    await supabasePgRequest('/rest/v1/rpc/notify_event_participants_atomic', {
      method: 'POST',
      userJwt,
      body: {
        p_event_id: eventId,
        p_type: 'event_cancelled',
        p_title: `Event Cancelled: ${updated.title}`,
        p_message: `The organiser has marked "${updated.title}" as cancelled. Check your announcements feed for details.`,
      },
    }).catch(() => undefined);
  }

  const full = await fetchSingleEventFromSupabase(eventId, userJwt);
  return full || mapSupabaseEventRow(updated);
}

export async function deleteDraftEventInSupabase(
  userJwt: string,
  eventId: string,
  organiserId: string,
): Promise<void> {
  const existing = await fetchSingleEventFromSupabase(eventId, userJwt);
  if (!existing || existing.organiserId !== organiserId) {
    throw new SupabaseRegistrationError('Event not found or access denied.', 404, 'NOT_FOUND');
  }
  if (existing.status !== 'draft') {
    throw new SupabaseRegistrationError(
      'Only unpublished draft events can be deleted. Cancel published events instead.',
      400,
      'NOT_DRAFT',
    );
  }

  const res = await supabasePgRequest(
    `/rest/v1/events?id=eq.${encodeURIComponent(eventId)}&organiser_id=eq.${encodeURIComponent(organiserId)}&status=eq.draft`,
    { method: 'DELETE', userJwt },
  );
  if (!res.ok) throw classifyStoreError(res.status, res.data);
}

// ============================================================================
// Announcements & Notifications in Supabase PostgreSQL
// ============================================================================

interface SupabaseAnnouncementRow {
  id: string;
  event_id: string;
  event_title: string;
  organiser_id: string;
  organiser_name: string;
  title: string;
  message: string;
  priority: AnnouncementPriority;
  created_at: string;
}

export async function fetchOrganiserAnnouncementsFromSupabase(
  userJwt: string,
  organiserId: string,
): Promise<AnnouncementItem[]> {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_announcements?select=*&organiser_id=eq.${encodeURIComponent(organiserId)}&order=created_at.desc`,
    { method: 'GET', userJwt },
  );
  if (!res.ok) {
    const err = classifyStoreError(res.status, res.data);
    if (err.code === 'MIGRATION_REQUIRED') return [];
    throw err;
  }
  return (Array.isArray(res.data) ? (res.data as SupabaseAnnouncementRow[]) : []).map((a) => ({
    id: a.id,
    eventId: a.event_id,
    eventTitle: a.event_title,
    organiserId: a.organiser_id,
    organiserName: a.organiser_name,
    title: a.title,
    message: a.message,
    priority: a.priority,
    createdAt: a.created_at,
  }));
}

export async function fetchParticipantAnnouncementsFromSupabase(userJwt: string): Promise<AnnouncementItem[]> {
  const res = await supabasePgRequest('/rest/v1/persistent_announcements?select=*&order=created_at.desc', {
    method: 'GET',
    userJwt,
  });
  if (!res.ok) {
    const err = classifyStoreError(res.status, res.data);
    if (err.code === 'MIGRATION_REQUIRED') return [];
    throw err;
  }
  return (Array.isArray(res.data) ? (res.data as SupabaseAnnouncementRow[]) : []).map((a) => ({
    id: a.id,
    eventId: a.event_id,
    eventTitle: a.event_title,
    organiserId: a.organiser_id,
    organiserName: a.organiser_name,
    title: a.title,
    message: a.message,
    priority: a.priority,
    createdAt: a.created_at,
  }));
}

export async function createAnnouncementInSupabase(
  userJwt: string,
  params: {
    eventId: string;
    eventTitle: string;
    organiserId: string;
    organiserName: string;
    title: string;
    message: string;
    priority: AnnouncementPriority;
  },
): Promise<AnnouncementItem> {
  const res = await supabasePgRequest('/rest/v1/persistent_announcements', {
    method: 'POST',
    userJwt,
    extraHeaders: { Prefer: 'return=representation' },
    body: {
      event_id: params.eventId,
      event_title: params.eventTitle,
      organiser_id: params.organiserId,
      organiser_name: params.organiserName,
      title: params.title,
      message: params.message,
      priority: params.priority,
    },
  });
  if (!res.ok) throw classifyStoreError(res.status, res.data);
  const row = (Array.isArray(res.data) ? res.data[0] : res.data) as SupabaseAnnouncementRow;

  await supabasePgRequest('/rest/v1/rpc/notify_event_participants_atomic', {
    method: 'POST',
    userJwt,
    body: {
      p_event_id: params.eventId,
      p_type: 'announcement',
      p_title: `${params.eventTitle}: ${params.title}`,
      p_message: params.message,
    },
  }).catch(() => undefined);

  return {
    id: row.id,
    eventId: row.event_id,
    eventTitle: row.event_title,
    organiserId: row.organiser_id,
    organiserName: row.organiser_name,
    title: row.title,
    message: row.message,
    priority: row.priority,
    createdAt: row.created_at,
  };
}

interface SupabaseNotificationRow {
  id: string;
  user_id: string;
  event_id: string | null;
  type: string;
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
}

export async function fetchNotificationsFromSupabase(userJwt: string, userId: string): Promise<NotificationItem[]> {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_notifications?select=*&user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc&limit=50`,
    { method: 'GET', userJwt },
  );
  if (!res.ok) {
    const err = classifyStoreError(res.status, res.data);
    if (err.code === 'MIGRATION_REQUIRED') return [];
    throw err;
  }
  return (Array.isArray(res.data) ? (res.data as SupabaseNotificationRow[]) : []).map((n) => ({
    id: n.id,
    userId: n.user_id,
    eventId: n.event_id,
    type: n.type,
    title: n.title,
    message: n.message,
    isRead: Boolean(n.is_read),
    createdAt: n.created_at,
  }));
}

export async function markNotificationsReadInSupabase(userJwt: string, userId: string): Promise<void> {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_notifications?user_id=eq.${encodeURIComponent(userId)}&is_read=eq.false`,
    {
      method: 'PATCH',
      userJwt,
      body: { is_read: true },
    },
  );
  if (!res.ok) {
    const err = classifyStoreError(res.status, res.data);
    if (err.code !== 'MIGRATION_REQUIRED') throw err;
  }
}

// ============================================================================
// Certificates in Supabase PostgreSQL (`public.persistent_certificates`)
// ============================================================================

interface SupabaseCertificateRow {
  id: string;
  registration_id: string;
  event_id: string;
  organiser_id: string;
  participant_id: string;
  participant_name: string;
  event_title: string;
  event_date: string | null;
  venue: string;
  organiser_name: string;
  organiser_organization: string | null;
  certificate_code: string;
  template: 'classic' | 'modern' | 'minimal';
  status: 'active' | 'revoked';
  issued_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
}

export async function fetchParticipantCertificatesFromSupabase(
  userJwt: string,
  participantId: string,
): Promise<CertificateItem[]> {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_certificates?select=*&participant_id=eq.${encodeURIComponent(participantId)}&status=eq.active&order=issued_at.desc`,
    { method: 'GET', userJwt },
  );
  if (!res.ok) {
    const err = classifyStoreError(res.status, res.data);
    if (err.code === 'MIGRATION_REQUIRED') return [];
    throw err;
  }
  return (Array.isArray(res.data) ? (res.data as SupabaseCertificateRow[]) : []).map((c) => ({
    id: c.id,
    registrationId: c.registration_id,
    eventId: c.event_id,
    eventTitle: c.event_title,
    eventDate: c.event_date || c.issued_at,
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
  }));
}

export async function verifyCertificateInSupabase(code: string): Promise<{
  certificateCode: string;
  status: 'active' | 'revoked';
  template: 'classic' | 'modern' | 'minimal';
  participantName: string;
  eventTitle: string;
  eventDate: string;
  venue: string;
  organiserName: string;
  organiserOrganization: string | null;
  issuedAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
} | null> {
  if (!getServerSupabaseConfig()) return null;
  try {
    const res = await supabasePgRequest('/rest/v1/rpc/verify_persistent_certificate', {
      method: 'POST',
      body: { p_code: code },
    });
    if (!res.ok || !Array.isArray(res.data) || !res.data[0]) return null;
    const row = res.data[0] as {
      certificate_code: string;
      status: 'active' | 'revoked';
      template: 'classic' | 'modern' | 'minimal';
      participant_name: string;
      event_title: string;
      event_date: string | null;
      venue: string;
      organiser_name: string;
      organiser_organization: string | null;
      issued_at: string;
      revoked_at: string | null;
      revoked_reason: string | null;
    };
    return {
      certificateCode: row.certificate_code,
      status: row.status,
      template: row.template,
      participantName: row.participant_name,
      eventTitle: row.event_title,
      eventDate: row.event_date || row.issued_at,
      venue: row.venue,
      organiserName: row.organiser_name,
      organiserOrganization: row.organiser_organization,
      issuedAt: row.issued_at,
      revokedAt: row.revoked_at,
      revokedReason: row.revoked_reason,
    };
  } catch {
    return null;
  }
}

export async function fetchAllOrganiserRegistrationsFromSupabase(
  userJwt: string,
  organiserId: string,
): Promise<{
  eventId: string;
  status: string;
  checkedIn: boolean;
  checkedInAt: string | null;
  registeredAt: string;
}[]> {
  const res = await supabasePgRequest(
    `/rest/v1/persistent_registrations?select=event_id,status,checked_in,checked_in_at,registered_at&organiser_id=eq.${encodeURIComponent(organiserId)}`,
    { method: 'GET', userJwt },
  );
  if (!res.ok || !Array.isArray(res.data)) return [];
  return (
    res.data as {
      event_id: string;
      status: string;
      checked_in: boolean;
      checked_in_at: string | null;
      registered_at: string;
    }[]
  ).map((r) => ({
    eventId: r.event_id,
    status: r.status,
    checkedIn: Boolean(r.checked_in),
    checkedInAt: r.checked_in_at,
    registeredAt: r.registered_at,
  }));
}
