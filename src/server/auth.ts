import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db.ts';
import type { UserProfile, UserRole } from '../types.ts';

const SESSION_COOKIE_NAME = 'je_session';
const SESSION_TTL_DAYS = 7;

// Short-lived in-memory cache for verified Supabase access tokens
const supabaseTokenCache = new Map<string, { user: UserProfile; expiresAt: number }>();
const SUPABASE_TOKEN_CACHE_TTL_MS = 60_000;

export type ServerSupabaseKeyFormat =
  | 'jwt_anon'
  | 'publishable'
  | 'secret_rejected'
  | 'invalid_format'
  | 'missing';

export interface ServerSupabaseDiagnostics {
  configured: boolean;
  hasUrl: boolean;
  urlValid: boolean;
  urlHost: string | null;
  urlSource: 'SUPABASE_URL' | 'VITE_SUPABASE_URL' | 'missing';
  hasAnonKey: boolean;
  keyFormat: ServerSupabaseKeyFormat;
  keySource: 'SUPABASE_ANON_KEY' | 'VITE_SUPABASE_ANON_KEY' | 'missing';
  configError: string | null;
}

export function cleanServerEnv(value: string | undefined): string {
  if (!value) return '';
  let cleaned = value.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function decodeJwtRole(token: string): string | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as { role?: unknown };
    return typeof parsed.role === 'string' ? parsed.role : null;
  } catch {
    return null;
  }
}

function classifyServerKey(key: string): { valid: boolean; format: ServerSupabaseKeyFormat; error?: string } {
  if (!key) return { valid: false, format: 'missing' };
  if (/\s/.test(key)) {
    return { valid: false, format: 'invalid_format', error: 'Supabase anon key contains whitespace.' };
  }
  if (key.startsWith('sb_secret_')) {
    return {
      valid: false,
      format: 'secret_rejected',
      error: 'Secret key (sb_secret_*) is not permitted as VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY.',
    };
  }
  if (key.startsWith('sb_publishable_')) {
    return key.length >= 24
      ? { valid: true, format: 'publishable' }
      : { valid: false, format: 'invalid_format', error: 'Supabase publishable key appears truncated.' };
  }
  if (key.startsWith('eyJ') && key.split('.').length === 3) {
    const role = decodeJwtRole(key);
    if (role === 'service_role') {
      return {
        valid: false,
        format: 'secret_rejected',
        error: 'service_role JWT is not permitted as VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY.',
      };
    }
    return { valid: true, format: 'jwt_anon' };
  }
  return { valid: false, format: 'invalid_format', error: 'Supabase anon key does not match a valid public key format.' };
}

export function getServerSupabaseDiagnostics(): ServerSupabaseDiagnostics {
  const envUrl = cleanServerEnv(process.env.SUPABASE_URL);
  const viteUrl = cleanServerEnv(process.env.VITE_SUPABASE_URL);
  const rawUrl = (envUrl || viteUrl).replace(/\/+$/, '');
  const urlSource: ServerSupabaseDiagnostics['urlSource'] = envUrl
    ? 'SUPABASE_URL'
    : viteUrl
      ? 'VITE_SUPABASE_URL'
      : 'missing';

  const envKey = cleanServerEnv(process.env.SUPABASE_ANON_KEY);
  const viteKey = cleanServerEnv(process.env.VITE_SUPABASE_ANON_KEY);
  const rawKey = envKey || viteKey;
  const keySource: ServerSupabaseDiagnostics['keySource'] = envKey
    ? 'SUPABASE_ANON_KEY'
    : viteKey
      ? 'VITE_SUPABASE_ANON_KEY'
      : 'missing';

  let urlValid = false;
  let urlHost: string | null = null;
  let urlError: string | null = null;

  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        urlError = 'Supabase URL must start with https://.';
      } else if (
        parsed.hostname === 'supabase.com' ||
        parsed.hostname === 'app.supabase.com' ||
        parsed.pathname.includes('/dashboard')
      ) {
        urlError = 'Supabase URL points to the Dashboard instead of the Project API URL.';
        urlHost = parsed.host;
      } else {
        urlValid = true;
        urlHost = parsed.host;
      }
    } catch {
      urlError = 'Supabase URL is not a valid URL.';
    }
  }

  const keyInfo = classifyServerKey(rawKey);
  const configError =
    urlError ||
    keyInfo.error ||
    (!rawUrl && rawKey ? 'VITE_SUPABASE_URL is missing.' : rawUrl && !rawKey ? 'VITE_SUPABASE_ANON_KEY is missing.' : null);

  return {
    configured: Boolean(urlValid && keyInfo.valid && !configError),
    hasUrl: Boolean(rawUrl),
    urlValid,
    urlHost,
    urlSource,
    hasAnonKey: Boolean(rawKey),
    keyFormat: keyInfo.format,
    keySource,
    configError,
  };
}

export function getServerSupabaseConfig(): { url: string; anonKey: string } | null {
  const diag = getServerSupabaseDiagnostics();
  if (!diag.configured) return null;
  const rawUrl = cleanServerEnv(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL).replace(/\/+$/, '');
  const anonKey = cleanServerEnv(process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY);
  try {
    const parsed = new URL(rawUrl);
    return { url: parsed.origin, anonKey };
  } catch {
    return null;
  }
}

export interface AuthenticatedRequest extends Request {
  user?: UserProfile;
  authMethod?: 'bearer' | 'cookie';
  sessionToken?: string;
  supabaseAccessToken?: string;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || storedHash === '!locked' || storedHash === '!supabase' || !storedHash.includes(':')) {
    return false;
  }
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSession(userId: string): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();

  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    tokenHash,
    userId,
    expiresAt,
  );

  return { token, expiresAt };
}

export function revokeSession(token: string): void {
  const tokenHash = hashToken(token);
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  supabaseTokenCache.delete(tokenHash);
}

export function setSessionCookie(res: Response, token: string): void {
  const maxAgeSeconds = SESSION_TTL_DAYS * 24 * 60 * 60;
  // Emit HttpOnly; Secure; SameSite=None; Partitioned directly so iframe preview persists sessions safely
  const cookieHeader = `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=None; Partitioned`;
  res.append('Set-Cookie', cookieHeader);
}

export function clearSessionCookie(res: Response): void {
  const cookieHeader = `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`;
  res.append('Set-Cookie', cookieHeader);
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function resolveUserFromLocalSession(token: string): UserProfile | null {
  // Never trust ephemeral SQLite sessions on Vercel when Supabase is configured
  if (process.env.VERCEL && getServerSupabaseConfig()) {
    return null;
  }

  const tokenHash = hashToken(token);
  const row = db
    .prepare(
      `SELECT p.id, p.email, p.full_name, p.role, p.organization, p.created_at, s.expires_at
       FROM sessions s
       INNER JOIN profiles p ON p.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash) as
    | {
        id: string;
        email: string;
        full_name: string;
        role: UserRole;
        organization: string | null;
        created_at: string;
        expires_at: string;
      }
    | undefined;

  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    organization: row.organization,
    createdAt: row.created_at,
  };
}

/**
 * Resolves the authoritative user profile from Supabase PostgreSQL `public.profiles`
 * using the authenticated user's own JWT (RLS enforces `auth.uid() = id`).
 * Auto-provisions the profile row in Supabase if the auth trigger hasn't created it yet.
 */
async function syncSupabaseProfileRow(
  cfg: { url: string; anonKey: string },
  token: string,
  fallback: {
    id: string;
    email: string;
    fullName: string;
    role: UserRole;
    organization: string | null;
    emailConfirmed: boolean;
    createdAt: string;
  },
): Promise<UserProfile> {
  try {
    const profileRes = await fetch(
      `${cfg.url}/rest/v1/profiles?select=id,email,full_name,role,organization,created_at&id=eq.${encodeURIComponent(fallback.id)}&limit=1`,
      {
        method: 'GET',
        headers: {
          apikey: cfg.anonKey,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(6000),
      },
    );

    if (profileRes.ok) {
      const rows = (await profileRes.json()) as {
        id: string;
        email: string;
        full_name: string;
        role: string;
        organization: string | null;
        created_at: string;
      }[];

      if (Array.isArray(rows) && rows[0]) {
        const p = rows[0];
        return {
          id: p.id,
          email: p.email || fallback.email,
          fullName: p.full_name || fallback.fullName,
          role: p.role === 'organiser' ? 'organiser' : 'participant',
          organization: p.organization ?? null,
          emailConfirmed: fallback.emailConfirmed,
          createdAt: p.created_at || fallback.createdAt,
        };
      }

      // Row missing — attempt RLS-protected self-provisioning (auth.uid() = id)
      await fetch(`${cfg.url}/rest/v1/profiles?on_conflict=id`, {
        method: 'POST',
        headers: {
          apikey: cfg.anonKey,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({
          id: fallback.id,
          email: fallback.email,
          full_name: fallback.fullName,
          role: fallback.role,
          organization: fallback.organization,
        }),
        signal: AbortSignal.timeout(6000),
      }).catch(() => undefined);
    }
  } catch {
    // Fall back safely to verified Supabase Auth JWT user_metadata
  }

  return {
    id: fallback.id,
    email: fallback.email,
    fullName: fallback.fullName,
    role: fallback.role,
    organization: fallback.organization,
    emailConfirmed: fallback.emailConfirmed,
    createdAt: fallback.createdAt,
  };
}

async function resolveUserFromSupabaseJwt(token: string): Promise<UserProfile | null> {
  // Supabase access tokens are JWTs (header.payload.signature)
  if (token.split('.').length !== 3) return null;

  const cfg = getServerSupabaseConfig();
  if (!cfg) return null;

  const cacheKey = hashToken(token);
  const cached = supabaseTokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.user;
  }

  try {
    const response = await fetch(`${cfg.url}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: cfg.anonKey,
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) return null;
    const sbUser = (await response.json()) as {
      id?: string;
      email?: string;
      created_at?: string;
      email_confirmed_at?: string | null;
      user_metadata?: Record<string, unknown>;
    };

    if (!sbUser?.id || !sbUser?.email) return null;

    const email = sbUser.email.trim().toLowerCase();
    const fullName =
      typeof sbUser.user_metadata?.full_name === 'string' && sbUser.user_metadata.full_name.trim()
        ? sbUser.user_metadata.full_name.trim()
        : email.split('@')[0] || 'JustEvent Member';
    const role: UserRole = sbUser.user_metadata?.role === 'organiser' ? 'organiser' : 'participant';
    const organization =
      role === 'organiser' && typeof sbUser.user_metadata?.organization === 'string'
        ? sbUser.user_metadata.organization.trim() || null
        : null;
    const createdAt = sbUser.created_at || new Date().toISOString();

    const profile = await syncSupabaseProfileRow(cfg, token, {
      id: sbUser.id,
      email,
      fullName,
      role,
      organization,
      emailConfirmed: Boolean(sbUser.email_confirmed_at),
      createdAt,
    });

    // Keep a non-authoritative local shadow profile in local dev only (never used as source of truth)
    if (!process.env.VERCEL) {
      try {
        db.prepare(
          `INSERT INTO profiles (id, email, password_hash, full_name, role, organization, is_demo, email_confirmed, created_at)
           VALUES (?, ?, '!supabase', ?, ?, ?, 0, 1, ?)
           ON CONFLICT(id) DO UPDATE SET
             full_name = excluded.full_name,
             role = excluded.role,
             organization = excluded.organization`,
        ).run(profile.id, profile.email, profile.fullName, profile.role, profile.organization, profile.createdAt);
      } catch {
        // Ignore shadow conflict if email existed locally in dev
      }
    }

    supabaseTokenCache.set(cacheKey, {
      user: profile,
      expiresAt: Date.now() + SUPABASE_TOKEN_CACHE_TTL_MS,
    });
    return profile;
  } catch {
    return null;
  }
}

async function resolveUserFromToken(token: string): Promise<{ user: UserProfile; isSupabase: boolean } | null> {
  // Always try Supabase Auth JWT verification first when token looks like a JWT
  if (token.split('.').length === 3) {
    const sb = await resolveUserFromSupabaseJwt(token);
    if (sb) return { user: sb, isSupabase: true };
  }
  const local = resolveUserFromLocalSession(token);
  if (local) return { user: local, isSupabase: false };
  return null;
}

function extractAuth(req: Request): { token: string; method: 'bearer' | 'cookie' } | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token) return { token, method: 'bearer' };
  }

  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) {
    return { token: cookieToken, method: 'cookie' };
  }

  return null;
}

function verifyCsrfForCookieMutation(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }
  // Custom header check (blocks simple cross-site form/CORS requests)
  if (req.headers['x-requested-with'] === 'JustEvent') {
    return true;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  if (origin && host) {
    try {
      const parsed = new URL(origin);
      if (parsed.host === host) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function optionalAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction): void {
  const extracted = extractAuth(req);
  if (!extracted) {
    next();
    return;
  }
  void resolveUserFromToken(extracted.token)
    .then((resolved) => {
      if (resolved) {
        req.user = resolved.user;
        req.authMethod = extracted.method;
        req.sessionToken = extracted.token;
        if (resolved.isSupabase) {
          req.supabaseAccessToken = extracted.token;
        }
      }
      next();
    })
    .catch(() => next());
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const extracted = extractAuth(req);
  if (!extracted) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  if (extracted.method === 'cookie' && !verifyCsrfForCookieMutation(req)) {
    res.status(403).json({ error: 'Invalid request origin.' });
    return;
  }

  void resolveUserFromToken(extracted.token)
    .then((resolved) => {
      if (!resolved) {
        res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
        return;
      }

      req.user = resolved.user;
      req.authMethod = extracted.method;
      req.sessionToken = extracted.token;
      if (resolved.isSupabase) {
        req.supabaseAccessToken = extracted.token;
      }
      next();
    })
    .catch(() => {
      res.status(401).json({ error: 'Unable to verify your session. Please sign in again.' });
    });
}

export function requireRole(role: UserRole) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.user.role !== role) {
      res.status(403).json({
        error:
          role === 'organiser'
            ? 'Access denied. Organiser privileges are required for this action.'
            : 'Access denied. Participant role is required for this action.',
      });
      return;
    }
    next();
  };
}
