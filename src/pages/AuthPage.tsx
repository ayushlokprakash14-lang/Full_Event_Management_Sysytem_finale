import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  CalendarCheck,
  CheckCircle2,
  KeyRound,
  MailCheck,
  Shield,
  UserCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { ApiError, isValidEmailFormat, normalizeEmail } from '../lib/api';
import type { UserRole } from '../types';

type AuthMode = 'login' | 'register' | 'forgot' | 'reset';

export function AuthPage() {
  const [searchParams] = useSearchParams();
  const modeParam = searchParams.get('mode');
  const initialMode: AuthMode =
    modeParam === 'register'
      ? 'register'
      : modeParam === 'forgot'
        ? 'forgot'
        : modeParam === 'reset'
          ? 'reset'
          : 'login';
  const initialRole: UserRole = searchParams.get('role') === 'organiser' ? 'organiser' : 'participant';
  const resetToken = searchParams.get('token') || undefined;
  const confirmedFlag = searchParams.get('confirmed') === '1';

  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [role, setRole] = useState<UserRole>(initialRole);
  const [fullName, setFullName] = useState('');
  const [organization, setOrganization] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(
    confirmedFlag ? 'Your email has been confirmed. You can now sign in with your credentials.' : null,
  );

  const { login, register, requestPasswordReset, completePasswordReset, resendConfirmationEmail, authProvider } =
    useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    if (modeParam === 'register' || modeParam === 'forgot' || modeParam === 'reset' || modeParam === 'login') {
      setMode(modeParam);
    }
  }, [modeParam]);

  const handleResendConfirmation = async () => {
    setResending(true);
    setError(null);
    try {
      const msg = await resendConfirmationEmail(email);
      setNotice(msg);
      notify('success', 'Confirmation email sent', msg);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to resend confirmation email.');
    } finally {
      setResending(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setErrorCode(null);
    setNotice(null);

    const normalizedEmail = normalizeEmail(email);

    if (mode !== 'reset' && !isValidEmailFormat(normalizedEmail)) {
      setError('Invalid email format. Please enter a valid email address.');
      setErrorCode('INVALID_EMAIL_FORMAT');
      return;
    }

    if ((mode === 'register' || mode === 'reset') && password.length < 8) {
      setError('Password must be at least 8 characters long.');
      setErrorCode('WEAK_PASSWORD');
      return;
    }

    if (mode === 'reset' && password !== confirmPassword) {
      setError('Passwords do not match. Please re-enter both fields.');
      return;
    }

    setSubmitting(true);

    try {
      if (mode === 'forgot') {
        const msg = await requestPasswordReset(normalizedEmail);
        setNotice(msg);
        notify('success', 'Password recovery requested', msg);
        return;
      }

      if (mode === 'reset') {
        const msg = await completePasswordReset(password, resetToken);
        setNotice(msg);
        setPassword('');
        setConfirmPassword('');
        notify('success', 'Password updated', msg);
        setMode('login');
        return;
      }

      if (mode === 'login') {
        const user = await login(normalizedEmail, password);
        notify(
          'success',
          `Welcome back, ${user.fullName}`,
          user.role === 'organiser' ? 'Signed in to Organiser Studio.' : 'Signed in to Participant Dashboard.',
        );
        navigate(user.role === 'organiser' ? '/organiser' : '/participant', { replace: true });
        return;
      }

      // Register mode
      const result = await register({
        fullName: fullName.trim(),
        email: normalizedEmail,
        password,
        role,
        organization: role === 'organiser' ? organization.trim() : undefined,
      });

      if (result.requiresEmailConfirmation || !result.user) {
        setNotice(result.message);
        notify('success', 'Confirmation email sent', result.message);
        setMode('login');
        return;
      }

      notify(
        'success',
        'Account successfully created',
        result.user.role === 'organiser' ? 'Signed in to Organiser Studio.' : 'Signed in to Participant Dashboard.',
      );
      navigate(result.user.role === 'organiser' ? '/organiser' : '/participant', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        setErrorCode(err.code || null);
      } else {
        setError('Authentication failed. Please check your connection and try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 grid grid-cols-1 lg:grid-cols-12">
      {/* Left architectural column */}
      <div className="hidden lg:flex lg:col-span-5 flex-col justify-between p-12 border-r border-slate-800/80 bg-[#0A101D]">
        <div>
          <Link to="/" className="text-xl font-display font-bold tracking-tight text-white">
            JustEvent
          </Link>
          <p className="text-sm text-indigo-400 mt-1">Every Event. One Platform.</p>
        </div>

        <div className="space-y-8">
          <h2 className="text-3xl font-display font-bold text-white leading-tight headline-balance">
            One account for verified passes or full event operations.
          </h2>
          <div className="space-y-5 text-sm text-slate-400">
            <div className="flex items-start gap-3">
              <UserCheck className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-slate-200">Participant Workspace</p>
                <p className="mt-0.5">
                  Discover 28+ campus, tech, sports, and cultural events, bookmark sessions, claim QR passes, and download verified PDF certificates.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <CalendarCheck className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-slate-200">Organiser Studio</p>
                <p className="mt-0.5">
                  Publish events, scan QR passes with duplicate protection, monitor no-show forecasts, track budgets, and export impact reports.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Shield className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-slate-200">Server-Enforced Role Isolation</p>
                <p className="mt-0.5">
                  Demo accounts are non-impersonable and all organiser actions verify authenticated role ownership server-side.
                </p>
              </div>
            </div>
          </div>
        </div>

        <p className="text-xs text-slate-500">JustEvent Full-Stack Event Platform</p>
      </div>

      {/* Right form column */}
      <div className="lg:col-span-7 flex flex-col justify-center px-6 py-12 sm:px-12">
        <div className="w-full max-w-md mx-auto">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white mb-8 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Home
          </Link>

          <div className="mb-8">
            <h1 className="text-2xl font-display font-bold text-white">
              {mode === 'login'
                ? 'Sign in to JustEvent'
                : mode === 'register'
                  ? 'Create your account'
                  : mode === 'forgot'
                    ? 'Reset your password'
                    : 'Choose a new password'}
            </h1>
            <p className="text-sm text-slate-400 mt-1.5">
              {mode === 'login'
                ? 'Enter your credentials to access your dashboard.'
                : mode === 'register'
                  ? 'Choose your role to get started immediately.'
                  : mode === 'forgot'
                    ? 'Enter your account email and we will send password recovery instructions.'
                    : 'Enter a strong new password (at least 8 characters) to finish recovery.'}
            </p>
          </div>

          {/* Mode switch segmented control (shown for Login / Register) */}
          {(mode === 'login' || mode === 'register') && (
            <div className="grid grid-cols-2 p-1 rounded-lg bg-[#0D1322] border border-slate-800 mb-6">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                  setErrorCode(null);
                }}
                className={`py-2 text-sm font-medium rounded-md transition-colors ${
                  mode === 'login' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                  setErrorCode(null);
                }}
                className={`py-2 text-sm font-medium rounded-md transition-colors ${
                  mode === 'register' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Create Account
              </button>
            </div>
          )}

          {notice && (
            <div className="mb-5 flex items-start gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{notice}</span>
            </div>
          )}

          {error && (
            <div className="mb-5 rounded-lg border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-sm text-rose-200 space-y-2.5">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
              {errorCode === 'EMAIL_NOT_CONFIRMED' && authProvider === 'supabase' && (
                <button
                  type="button"
                  disabled={resending}
                  onClick={() => void handleResendConfirmation()}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-300 hover:text-indigo-200 underline underline-offset-4"
                >
                  <MailCheck className="w-3.5 h-3.5" />
                  {resending ? 'Resending confirmation email...' : 'Resend confirmation email'}
                </button>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {mode === 'register' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-2">Account Role</label>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setRole('participant')}
                      className={`p-3.5 rounded-lg border text-left transition-colors ${
                        role === 'participant'
                          ? 'border-indigo-500 bg-indigo-600/15 text-white'
                          : 'border-slate-800 bg-[#0D1322] text-slate-400 hover:border-slate-700'
                      }`}
                    >
                      <p className="text-sm font-semibold">Participant</p>
                      <p className="text-xs text-slate-400 mt-0.5">Browse &amp; get QR passes</p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRole('organiser')}
                      className={`p-3.5 rounded-lg border text-left transition-colors ${
                        role === 'organiser'
                          ? 'border-indigo-500 bg-indigo-600/15 text-white'
                          : 'border-slate-800 bg-[#0D1322] text-slate-400 hover:border-slate-700'
                      }`}
                    >
                      <p className="text-sm font-semibold">Organiser</p>
                      <p className="text-xs text-slate-400 mt-0.5">Publish, scan &amp; analyze</p>
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="fullName" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Full Name
                  </label>
                  <input
                    id="fullName"
                    type="text"
                    required
                    minLength={2}
                    maxLength={100}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Alex Rivera"
                    className="w-full px-3.5 py-2.5 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 transition-colors"
                  />
                </div>

                {role === 'organiser' && (
                  <div>
                    <label htmlFor="organization" className="block text-xs font-medium text-slate-300 mb-1.5">
                      Organization / Collective (optional)
                    </label>
                    <div className="relative">
                      <Building2 className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        id="organization"
                        type="text"
                        maxLength={120}
                        value={organization}
                        onChange={(e) => setOrganization(e.target.value)}
                        placeholder="Acme Events Group"
                        className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 transition-colors"
                      />
                    </div>
                  </div>
                )}
              </>
            )}

            {mode !== 'reset' && (
              <div>
                <label htmlFor="email" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Email Address
                </label>
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onBlur={() => setEmail((prev) => prev.trim())}
                  placeholder="you@example.com"
                  className="w-full px-3.5 py-2.5 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 transition-colors"
                />
              </div>
            )}

            {mode !== 'forgot' && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="password" className="block text-xs font-medium text-slate-300">
                    {mode === 'reset' ? 'New Password' : 'Password'}
                  </label>
                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => {
                        setMode('forgot');
                        setError(null);
                        setNotice(null);
                      }}
                      className="text-xs font-medium text-indigo-400 hover:text-indigo-300 transition-colors"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <input
                  id="password"
                  type="password"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'login' ? 'Enter your password' : 'Minimum 8 characters'}
                  className="w-full px-3.5 py-2.5 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 transition-colors"
                />
              </div>
            )}

            {mode === 'reset' && (
              <div>
                <label htmlFor="confirmPassword" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Confirm New Password
                </label>
                <input
                  id="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your new password"
                  className="w-full px-3.5 py-2.5 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 transition-colors"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors mt-2"
            >
              {(mode === 'forgot' || mode === 'reset') && <KeyRound className="w-4 h-4" />}
              {submitting
                ? mode === 'login'
                  ? 'Signing in...'
                  : mode === 'register'
                    ? 'Creating account...'
                    : mode === 'forgot'
                      ? 'Sending recovery link...'
                      : 'Updating password...'
                : mode === 'login'
                  ? 'Sign In'
                  : mode === 'register'
                    ? `Create ${role === 'organiser' ? 'Organiser' : 'Participant'} Account`
                    : mode === 'forgot'
                      ? 'Send Password Reset Link'
                      : 'Save New Password'}
            </button>

            {(mode === 'forgot' || mode === 'reset') && (
              <div className="text-center pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                    setNotice(null);
                  }}
                  className="text-xs font-medium text-slate-400 hover:text-white transition-colors"
                >
                  Return to Sign In
                </button>
              </div>
            )}
          </form>
        </div>
      </div>
    </div>
  );
}
