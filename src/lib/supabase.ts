import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type SupabaseKeyFormat =
  | 'jwt_anon'
  | 'publishable'
  | 'secret_rejected'
  | 'invalid_format'
  | 'missing';

function cleanEnvValue(value: string | undefined): string {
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

function decodeJwtPayloadRole(token: string): string | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const decoded =
      typeof atob === 'function'
        ? atob(padded)
        : Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded) as { role?: unknown };
    return typeof parsed.role === 'string' ? parsed.role : null;
  } catch {
    return null;
  }
}

export function validateSupabaseUrl(value: string): {
  valid: boolean;
  normalized: string;
  host: string | null;
  error?: string;
} {
  const cleaned = cleanEnvValue(value).replace(/\/+$/, '');
  if (!cleaned) return { valid: false, normalized: '', host: null };

  if (/^postgres(ql)?:\/\//i.test(cleaned)) {
    return {
      valid: false,
      normalized: '',
      host: null,
      error:
        'VITE_SUPABASE_URL is set to a PostgreSQL connection string instead of the Project API URL (https://<project-ref>.supabase.co).',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return {
      valid: false,
      normalized: '',
      host: null,
      error: 'VITE_SUPABASE_URL is not a valid URL. Expected https://<project-ref>.supabase.co.',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      valid: false,
      normalized: '',
      host: null,
      error: 'VITE_SUPABASE_URL must start with https:// (e.g. https://<project-ref>.supabase.co).',
    };
  }

  if (
    parsed.hostname === 'supabase.com' ||
    parsed.hostname === 'app.supabase.com' ||
    parsed.pathname.includes('/dashboard')
  ) {
    return {
      valid: false,
      normalized: '',
      host: parsed.host,
      error:
        'VITE_SUPABASE_URL is set to the Supabase Dashboard URL instead of your Project API URL. Copy Project URL (https://<project-ref>.supabase.co) from Supabase Settings -> API.',
    };
  }

  return { valid: true, normalized: parsed.origin, host: parsed.host };
}

export function validateSupabaseAnonKey(value: string): {
  valid: boolean;
  format: SupabaseKeyFormat;
  error?: string;
} {
  const cleaned = cleanEnvValue(value);
  if (!cleaned) {
    return { valid: false, format: 'missing' };
  }

  if (/\s/.test(cleaned)) {
    return {
      valid: false,
      format: 'invalid_format',
      error:
        'VITE_SUPABASE_ANON_KEY contains whitespace or line breaks. Re-copy the public anon/publishable key from Supabase Settings -> API.',
    };
  }

  if (cleaned.startsWith('sb_secret_')) {
    return {
      valid: false,
      format: 'secret_rejected',
      error:
        'VITE_SUPABASE_ANON_KEY is set to a Supabase secret key (sb_secret_*). Never use secret keys in frontend code — replace it with your public anon or publishable key.',
    };
  }

  if (cleaned.startsWith('sb_publishable_')) {
    if (cleaned.length < 24) {
      return {
        valid: false,
        format: 'invalid_format',
        error: 'VITE_SUPABASE_ANON_KEY appears truncated. Re-copy the full publishable key from Supabase Settings -> API.',
      };
    }
    return { valid: true, format: 'publishable' };
  }

  if (cleaned.startsWith('eyJ') && cleaned.split('.').length === 3) {
    const role = decodeJwtPayloadRole(cleaned);
    if (role === 'service_role') {
      return {
        valid: false,
        format: 'secret_rejected',
        error:
          'VITE_SUPABASE_ANON_KEY is set to a Supabase service_role JWT. Never expose service_role keys in frontend code — replace it with the public anon key.',
      };
    }
    return { valid: true, format: 'jwt_anon' };
  }

  return {
    valid: false,
    format: 'invalid_format',
    error:
      'VITE_SUPABASE_ANON_KEY does not match a valid Supabase public key format (expected eyJ... anon JWT or sb_publishable_... key).',
  };
}

// CRITICAL: Always read import.meta.env.VITE_* as direct static expressions so Vite's
// production bundler statically replaces both variables at build time.
const rawUrlEnv: string | undefined =
  typeof import.meta !== 'undefined' && import.meta.env
    ? (import.meta.env.VITE_SUPABASE_URL as string | undefined)
    : undefined;

const rawAnonKeyEnv: string | undefined =
  typeof import.meta !== 'undefined' && import.meta.env
    ? (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)
    : undefined;

const isProductionBuild: boolean =
  typeof import.meta !== 'undefined' && import.meta.env ? Boolean(import.meta.env.PROD) : false;

const rawUrlInput = cleanEnvValue(rawUrlEnv);
const rawAnonKey = cleanEnvValue(rawAnonKeyEnv);

const urlCheck = validateSupabaseUrl(rawUrlInput);
const keyCheck = validateSupabaseAnonKey(rawAnonKey);

export const supabaseConfigError: string | null =
  urlCheck.error ||
  keyCheck.error ||
  (Boolean(rawUrlInput) && !Boolean(rawAnonKey)
    ? 'VITE_SUPABASE_ANON_KEY is missing from the frontend build. Add VITE_SUPABASE_ANON_KEY in Vercel and trigger a fresh deployment.'
    : !Boolean(rawUrlInput) && Boolean(rawAnonKey)
      ? 'VITE_SUPABASE_URL is missing from the frontend build. Add VITE_SUPABASE_URL in Vercel and trigger a fresh deployment.'
      : isProductionBuild && !Boolean(rawUrlInput) && !Boolean(rawAnonKey)
        ? 'Supabase environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY) were not present during the Vite production build. Verify them in Vercel and redeploy with build cache cleared.'
        : null);

export const hasPartialSupabaseConfig = Boolean(supabaseConfigError);
export const isSupabaseConfigured = Boolean(urlCheck.valid && keyCheck.valid && !supabaseConfigError);
export const isProductionRuntime = isProductionBuild;

export interface SupabaseClientDiagnostics {
  mode: 'production' | 'development';
  hasUrl: boolean;
  urlValid: boolean;
  urlHost: string | null;
  hasAnonKey: boolean;
  keyFormat: SupabaseKeyFormat;
  configured: boolean;
  configError: string | null;
}

export const supabaseDiagnostics: SupabaseClientDiagnostics = {
  mode: isProductionBuild ? 'production' : 'development',
  hasUrl: Boolean(rawUrlInput),
  urlValid: urlCheck.valid,
  urlHost: urlCheck.host,
  hasAnonKey: Boolean(rawAnonKey),
  keyFormat: keyCheck.format,
  configured: isSupabaseConfigured,
  configError: supabaseConfigError,
};

// Safe diagnostic logging (NEVER prints actual API keys, tokens, or secrets)
if (typeof window !== 'undefined' && typeof console !== 'undefined') {
  console.info('[JustEvent Supabase Config]', supabaseDiagnostics);
}

/**
 * Browser-safe Supabase fetch wrapper.
 * Routes requests through our same-origin `/api/supabase/*` server proxy first so
 * ISP/DNS blocks on `*.supabase.co` (common across mobile & broadband networks) and
 * cross-origin browser restrictions never break sign-up or sign-in.
 * Automatically falls back to direct Supabase requests if the deployment has no server proxy.
 */
function createResilientSupabaseFetch(supabaseOrigin: string): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawRequestUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    const canUseSameOriginProxy =
      typeof window !== 'undefined' &&
      Boolean(window.location?.origin) &&
      rawRequestUrl.startsWith(supabaseOrigin);

    if (canUseSameOriginProxy) {
      const parsed = new URL(rawRequestUrl);
      const isProxyablePath =
        parsed.pathname.startsWith('/auth/v1/') || parsed.pathname.startsWith('/rest/v1/');

      if (isProxyablePath) {
        const proxyUrl = `${window.location.origin}/api/supabase${parsed.pathname}${parsed.search}`;
        try {
          const proxyHeaders = new Headers(
            init?.headers ?? (input instanceof Request ? input.headers : undefined),
          );
          proxyHeaders.set('X-Requested-With', 'JustEvent');

          const proxyRes = await fetch(proxyUrl, {
            method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
            headers: proxyHeaders,
            body: init?.body,
            signal: init?.signal,
          });

          const contentType = proxyRes.headers.get('content-type') || '';
          const isStaticHtml404 = proxyRes.status === 404 && contentType.includes('text/html');

          // If the server proxy isn't configured (501) or this is a static host without /api (HTML 404), fall back to direct fetch
          if (proxyRes.status === 501 || isStaticHtml404) {
            return fetch(input, init);
          }

          // If server proxy got 502 (e.g., regional block on serverless host), try direct fetch once before returning the proxy's diagnostic 502
          if (proxyRes.status === 502) {
            try {
              const directRes = await fetch(input, {
                ...init,
                signal: init?.signal ?? AbortSignal.timeout(8000),
              });
              return directRes;
            } catch {
              return proxyRes;
            }
          }

          return proxyRes;
        } catch {
          // If same-origin proxy request itself fails, try direct Supabase URL before failing
          return fetch(input, init);
        }
      }
    }

    return fetch(input, init);
  };
}

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(urlCheck.normalized, rawAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
      global: {
        fetch: createResilientSupabaseFetch(urlCheck.normalized),
      },
    })
  : null;

export interface MappedAuthError {
  code:
    | 'INVALID_EMAIL_FORMAT'
    | 'INVALID_CREDENTIALS'
    | 'EMAIL_NOT_CONFIRMED'
    | 'ACCOUNT_EXISTS'
    | 'WEAK_PASSWORD'
    | 'RATE_LIMITED'
    | 'NETWORK_ERROR'
    | 'CONFIG_ERROR'
    | 'AUTH_ERROR';
  message: string;
}

/**
 * Maps Supabase Auth errors into accurate, distinct user-facing messages.
 * Never collapses credential, confirmation, or network failures into "Invalid email".
 */
export function mapSupabaseAuthError(err: unknown): MappedAuthError {
  const raw =
    err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string'
      ? (err as { message: string }).message
      : err && typeof err === 'object' && 'msg' in err && typeof (err as { msg: unknown }).msg === 'string'
        ? (err as { msg: string }).msg
        : err && typeof err === 'object' && 'error' in err && typeof (err as { error: unknown }).error === 'string'
          ? (err as { error: string }).error
          : typeof err === 'string'
            ? err
            : '';

  const lower = raw.toLowerCase();

  if (
    lower.includes('supabase_unreachable') ||
    lower.includes('unable to reach the configured supabase') ||
    lower.includes('supabase project is active')
  ) {
    return {
      code: 'CONFIG_ERROR',
      message:
        raw ||
        'Unable to reach the configured Supabase project. Verify in Supabase Dashboard that the project is active (not paused) and VITE_SUPABASE_URL is correct.',
    };
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('fetch failed') ||
    lower.includes('load failed')
  ) {
    return {
      code: 'NETWORK_ERROR',
      message:
        'Could not reach the authentication server. Your internet may be working fine — check that your Supabase project is not paused and that VITE_SUPABASE_URL / server proxy settings are valid.',
    };
  }

  if (lower.includes('email not confirmed') || lower.includes('email_not_confirmed')) {
    return {
      code: 'EMAIL_NOT_CONFIRMED',
      message:
        'Your email address is not yet confirmed. Please check your inbox and click the confirmation link before signing in.',
    };
  }

  if (
    lower.includes('invalid login credentials') ||
    lower.includes('invalid_credentials') ||
    lower.includes('invalid email or password') ||
    lower.includes('incorrect email or password')
  ) {
    return {
      code: 'INVALID_CREDENTIALS',
      message: 'Incorrect email or password. Please double-check your credentials and try again.',
    };
  }

  if (
    lower.includes('user already registered') ||
    lower.includes('already registered') ||
    lower.includes('already exists') ||
    lower.includes('email_exists')
  ) {
    return {
      code: 'ACCOUNT_EXISTS',
      message: 'An account with this email already exists. Try signing in or resetting your password instead.',
    };
  }

  if (
    lower.includes('unable to validate email address') ||
    lower.includes('invalid format') ||
    lower.includes('invalid email format') ||
    lower.includes('email address is invalid')
  ) {
    return {
      code: 'INVALID_EMAIL_FORMAT',
      message: 'Invalid email format. Please enter a valid email address.',
    };
  }

  if (lower.includes('password should be at least') || lower.includes('weak password')) {
    return {
      code: 'WEAK_PASSWORD',
      message: 'Password must be at least 8 characters long.',
    };
  }

  if (lower.includes('rate limit') || lower.includes('too many requests') || lower.includes('over_email_send_rate_limit')) {
    return {
      code: 'RATE_LIMITED',
      message: 'Too many authentication requests. Please wait a moment and try again.',
    };
  }

  if (lower.includes('invalid api key') || lower.includes('no api key found')) {
    return {
      code: 'CONFIG_ERROR',
      message:
        'Supabase rejected the configured API key (Invalid API key). Verify that VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY belong to the same active Supabase project and trigger a fresh Vercel deployment.',
    };
  }

  if (lower.includes('supabase configuration') || lower.includes('dashboard url') || lower.includes('sb_secret_') || lower.includes('service_role')) {
    return {
      code: 'CONFIG_ERROR',
      message: raw || 'Supabase authentication configuration error. Verify VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.',
    };
  }

  return {
    code: 'AUTH_ERROR',
    message: raw || 'Authentication failed. Please try again.',
  };
}
