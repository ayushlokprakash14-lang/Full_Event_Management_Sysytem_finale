import { getServerSupabaseConfig } from './auth.ts';
import type { RegistrationItem, RegistrationStatus } from '../types.ts';

export interface SupabasePersistentRegistrationRow {
  id: string;
  event_id: string;
  organiser_id: string;
  participant_id: string;
  participant_name: string;
  participant_email: string;
  registration_code: string;
  qr_token: string | null;
  status: RegistrationStatus;
  waitlist_position: number | null;
  checked_in: boolean;
  checked_in_at: string | null;
  registered_at: string;
  updated_at?: string;
}

export interface SupabaseEventCountRow {
  event_id: string;
  confirmed_count: number;
  waitlist_count: number;
  checked_in_count: number;
}

export class SupabaseRegistrationError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'SupabaseRegistrationError';
    this.status = status;
    this.code = code;
  }
}

interface PostgrestErrorPayload {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

function parsePostgrestPayload(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

function classifySupabaseError(status: number, rawPayload: unknown): SupabaseRegistrationError {
  const payload = (rawPayload && typeof rawPayload === 'object' ? rawPayload : {}) as PostgrestErrorPayload;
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
      'Persistent Supabase storage is not initialized yet. Run supabase/migrations/005_unified_production_persistence.sql in your Supabase SQL Editor.',
      503,
      'MIGRATION_REQUIRED',
    );
  }

  if (pgCode === '23505' || lower.includes('already_registered') || lower.includes('already registered')) {
    return new SupabaseRegistrationError(
      lower.includes('waitlist')
        ? 'You are already on the waiting list for this event.'
        : 'You are already registered for this event.',
      409,
      'ALREADY_REGISTERED',
    );
  }

  if (pgCode === 'P0002' || lower.includes('not_found')) {
    return new SupabaseRegistrationError('Registration not found.', 404, 'NOT_FOUND');
  }

  if (lower.includes('already_cancelled')) {
    return new SupabaseRegistrationError('Registration is already cancelled.', 400, 'ALREADY_CANCELLED');
  }

  if (lower.includes('already_checked_in')) {
    return new SupabaseRegistrationError('Checked-in registrations cannot be cancelled.', 400, 'ALREADY_CHECKED_IN');
  }

  if (status === 401 || lower.includes('jwt') || lower.includes('authentication_required')) {
    return new SupabaseRegistrationError('Your session has expired. Please sign in again.', 401, 'SESSION_EXPIRED');
  }

  if (status === 403 || pgCode === '42501') {
    return new SupabaseRegistrationError('Access denied for this registration action.', 403, 'FORBIDDEN');
  }

  return new SupabaseRegistrationError(msg, status >= 400 && status < 600 ? status : 500, pgCode || 'SUPABASE_ERROR');
}

async function supabaseRestFetch(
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
  const data = parsePostgrestPayload(text);
  return { ok: response.ok, status: response.status, data };
}

export function mapSupabaseRegistrationRow(row: SupabasePersistentRegistrationRow): RegistrationItem {
  return {
    id: row.id,
    eventId: row.event_id,
    participantId: row.participant_id,
    participantName: row.participant_name || undefined,
    participantEmail: row.participant_email || undefined,
    registrationCode: row.registration_code,
    qrToken: row.qr_token,
    status: row.status,
    waitlistPosition: row.waitlist_position,
    checkedIn: Boolean(row.checked_in),
    checkedInAt: row.checked_in_at,
    registeredAt: row.registered_at,
  };
}

export async function fetchEventRegistrationCountsFromSupabase(
  userJwt?: string,
): Promise<Map<string, { confirmedCount: number; waitlistCount: number; checkedInCount: number }> | null> {
  if (!getServerSupabaseConfig()) return null;
  try {
    const res = await supabaseRestFetch('/rest/v1/rpc/get_event_registration_counts', {
      method: 'POST',
      userJwt,
      body: {},
    });
    if (!res.ok || !Array.isArray(res.data)) {
      return null;
    }
    const map = new Map<string, { confirmedCount: number; waitlistCount: number; checkedInCount: number }>();
    for (const row of res.data as SupabaseEventCountRow[]) {
      if (row && typeof row.event_id === 'string') {
        map.set(row.event_id, {
          confirmedCount: Number(row.confirmed_count || 0),
          waitlistCount: Number(row.waitlist_count || 0),
          checkedInCount: Number(row.checked_in_count || 0),
        });
      }
    }
    return map;
  } catch {
    return null;
  }
}

export async function fetchMyRegistrationsFromSupabase(
  userJwt: string,
  participantId: string,
  eventId?: string,
): Promise<RegistrationItem[]> {
  const filters = [`participant_id=eq.${encodeURIComponent(participantId)}`];
  if (eventId) {
    filters.push(`event_id=eq.${encodeURIComponent(eventId)}`);
  }
  const query = `/rest/v1/persistent_registrations?select=*&${filters.join('&')}&order=registered_at.desc`;
  const res = await supabaseRestFetch(query, { method: 'GET', userJwt });
  if (!res.ok) {
    throw classifySupabaseError(res.status, res.data);
  }
  const rows = Array.isArray(res.data) ? (res.data as SupabasePersistentRegistrationRow[]) : [];
  return rows.map(mapSupabaseRegistrationRow);
}

export async function fetchEventRegistrationsForOrganiserFromSupabase(
  userJwt: string,
  eventId: string,
): Promise<RegistrationItem[]> {
  const query = `/rest/v1/persistent_registrations?select=*&event_id=eq.${encodeURIComponent(eventId)}&order=registered_at.desc`;
  const res = await supabaseRestFetch(query, { method: 'GET', userJwt });
  if (!res.ok) {
    // Gracefully return empty if migration 004 isn't installed yet on organiser view
    const err = classifySupabaseError(res.status, res.data);
    if (err.code === 'MIGRATION_REQUIRED') return [];
    throw err;
  }
  const rows = Array.isArray(res.data) ? (res.data as SupabasePersistentRegistrationRow[]) : [];
  return rows.map(mapSupabaseRegistrationRow);
}

export async function registerForEventInSupabase(
  userJwt: string,
  params: {
    eventId: string;
    organiserId: string;
    capacity: number;
    baseConfirmedCount: number;
    participantName: string;
    participantEmail: string;
  },
): Promise<RegistrationItem> {
  const res = await supabaseRestFetch('/rest/v1/rpc/register_for_event_atomic', {
    method: 'POST',
    userJwt,
    body: {
      p_event_id: params.eventId,
      p_organiser_id: params.organiserId,
      p_capacity: params.capacity,
      p_base_confirmed_count: params.baseConfirmedCount,
      p_participant_name: params.participantName,
      p_participant_email: params.participantEmail,
    },
  });

  if (!res.ok) {
    throw classifySupabaseError(res.status, res.data);
  }

  const row = (Array.isArray(res.data) ? res.data[0] : res.data) as SupabasePersistentRegistrationRow | null;
  if (!row || !row.id) {
    throw new SupabaseRegistrationError(
      'Database did not return a confirmed registration record.',
      500,
      'INVALID_DB_RESPONSE',
    );
  }

  return mapSupabaseRegistrationRow(row);
}

export async function cancelRegistrationInSupabase(
  userJwt: string,
  params: {
    registrationId: string;
    capacity: number;
    baseConfirmedCount: number;
    eventTitle: string;
  },
): Promise<{ ok: boolean; eventId: string; waitlistPromoted: boolean }> {
  const res = await supabaseRestFetch('/rest/v1/rpc/cancel_registration_atomic', {
    method: 'POST',
    userJwt,
    body: {
      p_registration_id: params.registrationId,
      p_capacity: params.capacity,
      p_base_confirmed_count: params.baseConfirmedCount,
      p_event_title: params.eventTitle,
    },
  });

  if (!res.ok) {
    throw classifySupabaseError(res.status, res.data);
  }

  const payload = (res.data && typeof res.data === 'object' ? res.data : {}) as {
    ok?: boolean;
    event_id?: string;
    waitlist_promoted?: boolean;
  };

  return {
    ok: Boolean(payload.ok),
    eventId: String(payload.event_id || ''),
    waitlistPromoted: Boolean(payload.waitlist_promoted),
  };
}

export async function checkinRegistrationInSupabase(
  userJwt: string,
  eventId: string,
  qrOrCode: string,
): Promise<{
  status: 'valid' | 'duplicate' | 'wrong_event' | 'not_confirmed' | 'not_found' | 'invalid';
  message: string;
  checkedInAt?: string | null;
  registration?: RegistrationItem;
} | null> {
  if (!getServerSupabaseConfig()) return null;
  const res = await supabaseRestFetch('/rest/v1/rpc/checkin_persistent_registration', {
    method: 'POST',
    userJwt,
    body: {
      p_event_id: eventId,
      p_qr_or_code: qrOrCode,
    },
  });

  if (!res.ok) {
    const err = classifySupabaseError(res.status, res.data);
    if (err.code === 'MIGRATION_REQUIRED') return null;
    throw err;
  }

  const payload = (res.data && typeof res.data === 'object' ? res.data : {}) as {
    status?: 'valid' | 'duplicate' | 'wrong_event' | 'not_confirmed' | 'not_found' | 'invalid';
    message?: string;
    checked_in_at?: string | null;
    registration?: SupabasePersistentRegistrationRow;
  };

  if (!payload.status) return null;
  return {
    status: payload.status,
    message: payload.message || '',
    checkedInAt: payload.checked_in_at ?? null,
    registration: payload.registration ? mapSupabaseRegistrationRow(payload.registration) : undefined,
  };
}
