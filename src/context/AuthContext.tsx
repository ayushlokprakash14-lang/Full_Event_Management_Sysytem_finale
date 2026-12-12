import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ApiError, apiRequest, isValidEmailFormat, normalizeEmail, setMemoryToken } from '../lib/api';
import {
  hasPartialSupabaseConfig,
  isProductionRuntime,
  isSupabaseConfigured,
  mapSupabaseAuthError,
  supabase,
  supabaseConfigError,
} from '../lib/supabase';
import type { UserProfile, UserRole } from '../types';

export interface RegisterResult {
  user: UserProfile | null;
  requiresEmailConfirmation: boolean;
  message: string;
}

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  authProvider: 'supabase' | 'express';
  login: (email: string, password: string) => Promise<UserProfile>;
  register: (payload: {
    fullName: string;
    email: string;
    password: string;
    role: UserRole;
    organization?: string;
  }) => Promise<RegisterResult>;
  requestPasswordReset: (email: string) => Promise<string>;
  completePasswordReset: (newPassword: string, localToken?: string) => Promise<string>;
  resendConfirmationEmail: (email: string) => Promise<string>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function resolveSupabaseProfile(authUser: {
  id: string;
  email?: string;
  created_at?: string;
  email_confirmed_at?: string | null;
  user_metadata?: Record<string, unknown>;
}): Promise<UserProfile> {
  const email = normalizeEmail(authUser.email || '');
  const metaName =
    typeof authUser.user_metadata?.full_name === 'string' && authUser.user_metadata.full_name.trim()
      ? authUser.user_metadata.full_name.trim()
      : email.split('@')[0] || 'JustEvent Member';
  const metaRole: UserRole = authUser.user_metadata?.role === 'organiser' ? 'organiser' : 'participant';
  const metaOrg =
    metaRole === 'organiser' && typeof authUser.user_metadata?.organization === 'string'
      ? authUser.user_metadata.organization.trim() || null
      : null;

  if (supabase) {
    try {
      const { data: existing } = await supabase
        .from('profiles')
        .select('id, email, full_name, role, organization, created_at')
        .eq('id', authUser.id)
        .maybeSingle();

      if (existing) {
        return {
          id: existing.id,
          email: existing.email,
          fullName: existing.full_name,
          role: existing.role === 'organiser' ? 'organiser' : 'participant',
          organization: existing.organization ?? null,
          emailConfirmed: Boolean(authUser.email_confirmed_at),
          createdAt: existing.created_at,
        };
      }

      // Fallback profile creation if DB trigger has not run yet (enforced by RLS: auth.uid() = id)
      await supabase.from('profiles').upsert(
        {
          id: authUser.id,
          email,
          full_name: metaName,
          role: metaRole,
          organization: metaOrg,
        },
        { onConflict: 'id' },
      );
    } catch {
      // Fall back to authenticated user metadata if profile query is temporarily unavailable
    }
  }

  return {
    id: authUser.id,
    email,
    fullName: metaName,
    role: metaRole,
    organization: metaOrg,
    emailConfirmed: Boolean(authUser.email_confirmed_at),
    createdAt: authUser.created_at || new Date().toISOString(),
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const authProvider = isSupabaseConfigured || isProductionRuntime ? 'supabase' : 'express';

  const refreshUser = useCallback(async () => {
    try {
      if (isSupabaseConfigured && supabase) {
        const { data } = await supabase.auth.getSession();
        if (data.session?.user) {
          setMemoryToken(data.session.access_token);
          const profile = await resolveSupabaseProfile(data.session.user);
          setUser(profile);
        } else {
          setMemoryToken(null);
          setUser(null);
        }
        return;
      }

      if (isProductionRuntime) {
        setMemoryToken(null);
        setUser(null);
        return;
      }

      const data = await apiRequest<{ user: UserProfile | null; token?: string }>('/api/auth/me');
      if (data.token) {
        setMemoryToken(data.token);
      }
      setUser(data.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshUser();

    if (isSupabaseConfigured && supabase) {
      const { data: subscription } = supabase.auth.onAuthStateChange((_event, session) => {
        if (session?.user) {
          setMemoryToken(session.access_token);
          void resolveSupabaseProfile(session.user).then((profile) => {
            setUser(profile);
            setLoading(false);
          });
        } else {
          setMemoryToken(null);
          setUser(null);
          setLoading(false);
        }
      });
      return () => {
        subscription.subscription.unsubscribe();
      };
    }
    return undefined;
  }, [refreshUser]);

  const login = useCallback(async (rawEmail: string, password: string): Promise<UserProfile> => {
    if (hasPartialSupabaseConfig) {
      throw new ApiError(
        supabaseConfigError ||
          'Supabase configuration error: both VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be set correctly.',
        500,
        null,
        'CONFIG_ERROR',
      );
    }

    const email = normalizeEmail(rawEmail);
    if (!isValidEmailFormat(email)) {
      throw new ApiError('Invalid email format. Please enter a valid email address.', 400, null, 'INVALID_EMAIL_FORMAT');
    }
    if (!password) {
      throw new ApiError('Please enter your password.', 400, null, 'PASSWORD_REQUIRED');
    }

    if (isSupabaseConfigured && supabase) {
      let data: Awaited<ReturnType<typeof supabase.auth.signInWithPassword>>['data'];
      let error: Awaited<ReturnType<typeof supabase.auth.signInWithPassword>>['error'];
      try {
        const res = await supabase.auth.signInWithPassword({ email, password });
        data = res.data;
        error = res.error;
      } catch (thrown) {
        const mapped = mapSupabaseAuthError(thrown);
        throw new ApiError(mapped.message, 502, thrown, mapped.code);
      }
      if (error || !data.user || !data.session) {
        const mapped = mapSupabaseAuthError(error || 'Incorrect email or password.');
        throw new ApiError(mapped.message, 401, error, mapped.code);
      }
      setMemoryToken(data.session.access_token);
      const profile = await resolveSupabaseProfile(data.user);
      setUser(profile);
      return profile;
    }

    const data = await apiRequest<{ token: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setMemoryToken(data.token);
    setUser(data.user);
    return data.user;
  }, []);

  const register = useCallback(
    async (payload: {
      fullName: string;
      email: string;
      password: string;
      role: UserRole;
      organization?: string;
    }): Promise<RegisterResult> => {
      if (hasPartialSupabaseConfig) {
        throw new ApiError(
          supabaseConfigError ||
            'Supabase configuration error: both VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be set correctly.',
          500,
          null,
          'CONFIG_ERROR',
        );
      }

      const email = normalizeEmail(payload.email);
      const fullName = payload.fullName.trim();
      if (!fullName || fullName.length < 2) {
        throw new ApiError('Please enter your full name (at least 2 characters).', 400, null, 'INVALID_NAME');
      }
      if (!isValidEmailFormat(email)) {
        throw new ApiError('Invalid email format. Please enter a valid email address.', 400, null, 'INVALID_EMAIL_FORMAT');
      }
      if (payload.password.length < 8) {
        throw new ApiError('Password must be at least 8 characters long.', 400, null, 'WEAK_PASSWORD');
      }

      if (isSupabaseConfigured && supabase) {
        const emailRedirectTo = `${window.location.origin}/auth/callback`;
        let data: Awaited<ReturnType<typeof supabase.auth.signUp>>['data'];
        let error: Awaited<ReturnType<typeof supabase.auth.signUp>>['error'];
        try {
          const res = await supabase.auth.signUp({
            email,
            password: payload.password,
            options: {
              emailRedirectTo,
              data: {
                full_name: fullName,
                role: payload.role,
                organization: payload.role === 'organiser' ? payload.organization?.trim() || null : null,
              },
            },
          });
          data = res.data;
          error = res.error;
        } catch (thrown) {
          const mapped = mapSupabaseAuthError(thrown);
          throw new ApiError(mapped.message, 502, thrown, mapped.code);
        }

        if (error) {
          const mapped = mapSupabaseAuthError(error);
          throw new ApiError(mapped.message, 400, error, mapped.code);
        }

        // Supabase returns empty identities array when an account already exists with email confirmation enabled
        if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          throw new ApiError(
            'An account with this email already exists. Try signing in or resetting your password instead.',
            409,
            null,
            'ACCOUNT_EXISTS',
          );
        }

        if (data.session && data.user) {
          setMemoryToken(data.session.access_token);
          const profile = await resolveSupabaseProfile(data.user);
          setUser(profile);
          return {
            user: profile,
            requiresEmailConfirmation: false,
            message: 'Account successfully created.',
          };
        }

        return {
          user: null,
          requiresEmailConfirmation: true,
          message:
            'Account created! A confirmation email has been sent. Please verify your email address before signing in.',
        };
      }

      const data = await apiRequest<{
        token?: string;
        user?: UserProfile;
        requiresEmailConfirmation?: boolean;
        message?: string;
      }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          ...payload,
          fullName,
          email,
        }),
      });

      if (data.requiresEmailConfirmation || !data.token || !data.user) {
        return {
          user: null,
          requiresEmailConfirmation: true,
          message:
            data.message || 'Account created! A confirmation email has been sent. Verify your email before signing in.',
        };
      }

      setMemoryToken(data.token);
      setUser(data.user);
      return {
        user: data.user,
        requiresEmailConfirmation: false,
        message: 'Account successfully created.',
      };
    },
    [],
  );

  const requestPasswordReset = useCallback(async (rawEmail: string): Promise<string> => {
    const email = normalizeEmail(rawEmail);
    if (!isValidEmailFormat(email)) {
      throw new ApiError('Invalid email format. Please enter a valid email address.', 400, null, 'INVALID_EMAIL_FORMAT');
    }

    if (isSupabaseConfigured && supabase) {
      try {
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/auth/callback?type=recovery`,
        });
        if (error) {
          const mapped = mapSupabaseAuthError(error);
          throw new ApiError(mapped.message, 400, error, mapped.code);
        }
      } catch (err) {
        if (err instanceof ApiError) throw err;
        const mapped = mapSupabaseAuthError(err);
        throw new ApiError(mapped.message, 502, err, mapped.code);
      }
      return 'Password recovery email sent. Open the link in your inbox to choose a new password.';
    }

    const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    return res.message;
  }, []);

  const completePasswordReset = useCallback(async (newPassword: string, localToken?: string): Promise<string> => {
    if (newPassword.length < 8) {
      throw new ApiError('Password must be at least 8 characters long.', 400, null, 'WEAK_PASSWORD');
    }

    if (isSupabaseConfigured && supabase) {
      try {
        const { error } = await supabase.auth.updateUser({ password: newPassword });
        if (error) {
          const mapped = mapSupabaseAuthError(error);
          throw new ApiError(mapped.message, 400, error, mapped.code);
        }
      } catch (err) {
        if (err instanceof ApiError) throw err;
        const mapped = mapSupabaseAuthError(err);
        throw new ApiError(mapped.message, 502, err, mapped.code);
      }
      return 'Password reset successful. You can now sign in with your new password.';
    }

    const res = await apiRequest<{ message: string }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token: localToken, newPassword }),
    });
    return res.message;
  }, []);

  const resendConfirmationEmail = useCallback(async (rawEmail: string): Promise<string> => {
    const email = normalizeEmail(rawEmail);
    if (!isValidEmailFormat(email)) {
      throw new ApiError('Invalid email format. Please enter a valid email address.', 400, null, 'INVALID_EMAIL_FORMAT');
    }
    if (isSupabaseConfigured && supabase) {
      try {
        const { error } = await supabase.auth.resend({
          type: 'signup',
          email,
          options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
        });
        if (error) {
          const mapped = mapSupabaseAuthError(error);
          throw new ApiError(mapped.message, 400, error, mapped.code);
        }
      } catch (err) {
        if (err instanceof ApiError) throw err;
        const mapped = mapSupabaseAuthError(err);
        throw new ApiError(mapped.message, 502, err, mapped.code);
      }
      return 'Confirmation email resent. Please check your inbox and spam folder.';
    }
    return 'Email verification is active on Supabase-connected deployments.';
  }, []);

  const logout = useCallback(async () => {
    try {
      if (isSupabaseConfigured && supabase) {
        await supabase.auth.signOut();
      } else {
        await apiRequest('/api/auth/logout', { method: 'POST' });
      }
    } finally {
      setMemoryToken(null);
      setUser(null);
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        authProvider,
        login,
        register,
        requestPasswordReset,
        completePasswordReset,
        resendConfirmationEmail,
        logout,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
