import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const env = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};
const rawUrl = (env.VITE_SUPABASE_URL || '').trim();
const rawAnonKey = (env.VITE_SUPABASE_ANON_KEY || '').trim();

const isValidHttpUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
};

export const hasPartialSupabaseConfig =
  (Boolean(rawUrl) && !Boolean(rawAnonKey)) ||
  (!Boolean(rawUrl) && Boolean(rawAnonKey)) ||
  (Boolean(rawUrl) && !isValidHttpUrl(rawUrl));

export const isSupabaseConfigured = Boolean(rawUrl && rawAnonKey && isValidHttpUrl(rawUrl));

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(rawUrl, rawAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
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
      : typeof err === 'string'
        ? err
        : '';

  const lower = raw.toLowerCase();

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('fetch failed')
  ) {
    return {
      code: 'NETWORK_ERROR',
      message: 'Network connection error. Please check your internet connection and try again.',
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

  if (lower.includes('invalid api key') || lower.includes('supabase configuration')) {
    return {
      code: 'CONFIG_ERROR',
      message: 'Supabase authentication configuration error. Verify VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.',
    };
  }

  return {
    code: 'AUTH_ERROR',
    message: raw || 'Authentication failed. Please try again.',
  };
}
