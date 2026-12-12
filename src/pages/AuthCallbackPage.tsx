import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiRequest, setMemoryToken } from '../lib/api';
import { isSupabaseConfigured, mapSupabaseAuthError, supabase } from '../lib/supabase';
import type { UserProfile } from '../types';

export function AuthCallbackPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { refreshUser } = useAuth();

  const [status, setStatus] = useState<'working' | 'success' | 'error'>('working');
  const [message, setMessage] = useState('Completing authentication...');

  useEffect(() => {
    let active = true;

    async function handleCallback() {
      try {
        const typeParam = searchParams.get('type');
        const codeParam = searchParams.get('code');
        const localToken = searchParams.get('token');
        const errorDesc = searchParams.get('error_description') || searchParams.get('error');

        if (errorDesc) {
          throw new Error(decodeURIComponent(errorDesc));
        }

        // Case 1: Local password recovery link
        if (typeParam === 'recovery' && localToken && !isSupabaseConfigured) {
          navigate(`/auth?mode=reset&token=${encodeURIComponent(localToken)}`, { replace: true });
          return;
        }

        // Case 2: Local Express email verification callback
        if (localToken && !isSupabaseConfigured) {
          const res = await apiRequest<{ token: string; user: UserProfile }>('/api/auth/verify-email', {
            method: 'POST',
            body: JSON.stringify({ token: localToken }),
          });
          setMemoryToken(res.token);
          await refreshUser();
          if (!active) return;
          setStatus('success');
          setMessage('Email confirmed! Redirecting to your dashboard...');
          setTimeout(() => {
            navigate(res.user.role === 'organiser' ? '/organiser' : '/participant', { replace: true });
          }, 900);
          return;
        }

        // Case 3: Real Supabase Auth callback (PKCE ?code= or hash fragment session)
        if (isSupabaseConfigured && supabase) {
          if (codeParam) {
            const { error } = await supabase.auth.exchangeCodeForSession(codeParam);
            if (error) {
              throw new Error(mapSupabaseAuthError(error).message);
            }
          }

          const { data, error: sessError } = await supabase.auth.getSession();
          if (sessError) {
            throw new Error(mapSupabaseAuthError(sessError).message);
          }

          if (typeParam === 'recovery' || window.location.hash.includes('type=recovery')) {
            navigate('/auth?mode=reset', { replace: true });
            return;
          }

          if (data.session?.user) {
            await refreshUser();
            const role = data.session.user.user_metadata?.role === 'organiser' ? 'organiser' : 'participant';
            if (!active) return;
            setStatus('success');
            setMessage('Email verified and session restored. Redirecting to your workspace...');
            setTimeout(() => {
              navigate(role === 'organiser' ? '/organiser' : '/participant', { replace: true });
            }, 900);
            return;
          }

          // Confirmed email without automatic session -> send cleanly to Sign In with success notice
          navigate('/auth?mode=login&confirmed=1', { replace: true });
          return;
        }

        // Fallback if visited directly
        navigate('/auth?mode=login', { replace: true });
      } catch (err) {
        if (!active) return;
        setStatus('error');
        setMessage(
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Unable to complete email verification. The link may have expired.',
        );
      }
    }

    void handleCallback();
    return () => {
      active = false;
    };
  }, [navigate, refreshUser, searchParams]);

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 flex items-center justify-center p-6">
      <div className="max-w-md w-full rounded-2xl border border-slate-800 bg-[#0D1322] p-8 text-center space-y-5">
        {status === 'working' && <Loader2 className="w-8 h-8 text-indigo-400 mx-auto animate-spin" />}
        {status === 'success' && <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />}
        {status === 'error' && <AlertCircle className="w-8 h-8 text-rose-400 mx-auto" />}

        <div className="space-y-2">
          <h1 className="text-lg font-display font-semibold text-white">
            {status === 'working'
              ? 'Verifying your account'
              : status === 'success'
                ? 'Verification Complete'
                : 'Verification Link Issue'}
          </h1>
          <p className="text-sm text-slate-400 leading-relaxed">{message}</p>
        </div>

        {status === 'error' && (
          <div className="pt-2 flex items-center justify-center gap-3">
            <Link
              to="/auth?mode=login"
              className="px-4 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors"
            >
              Go to Sign In
            </Link>
            <Link
              to="/"
              className="px-4 py-2 text-sm font-medium text-slate-300 border border-slate-700 hover:bg-slate-800/60 rounded-lg transition-colors"
            >
              Home
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
