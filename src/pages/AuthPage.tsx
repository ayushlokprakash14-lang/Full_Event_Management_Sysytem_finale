import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Building2, CalendarCheck, Shield, UserCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { ApiError } from '../lib/api';
import type { UserRole } from '../types';

export function AuthPage() {
  const [searchParams] = useSearchParams();
  const initialMode = searchParams.get('mode') === 'register' ? 'register' : 'login';
  const initialRole: UserRole = searchParams.get('role') === 'organiser' ? 'organiser' : 'participant';

  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [role, setRole] = useState<UserRole>(initialRole);
  const [fullName, setFullName] = useState('');
  const [organization, setOrganization] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { login, register } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const user =
        mode === 'login'
          ? await login(email, password)
          : await register({
              fullName,
              email,
              password,
              role,
              organization: role === 'organiser' ? organization : undefined,
            });

      notify(
        'success',
        mode === 'login' ? `Welcome back, ${user.fullName}` : 'Account created',
        user.role === 'organiser'
          ? 'Signed in to Organiser Studio.'
          : 'Signed in to Participant Dashboard.',
      );

      navigate(user.role === 'organiser' ? '/organiser' : '/participant', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Authentication failed. Please check your details and try again.');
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
                <p className="mt-0.5">Discover published events, claim instant QR entry passes, track waitlist promotions, and download attendance certificates.</p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <CalendarCheck className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-slate-200">Organiser Studio</p>
                <p className="mt-0.5">Draft and publish events, build chronological timelines, scan QR passes with duplicate protection, and monitor live analytics.</p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Shield className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-slate-200">Server-Enforced Role Isolation</p>
                <p className="mt-0.5">All event mutations, attendee lists, and QR validations verify role ownership directly on the server.</p>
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
              {mode === 'login' ? 'Sign in to JustEvent' : 'Create your account'}
            </h1>
            <p className="text-sm text-slate-400 mt-1.5">
              {mode === 'login'
                ? 'Enter your credentials to access your dashboard.'
                : 'Choose your role to get started immediately.'}
            </p>
          </div>

          {/* Mode switch segmented control */}
          <div className="grid grid-cols-2 p-1 rounded-lg bg-[#0D1322] border border-slate-800 mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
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
              }}
              className={`py-2 text-sm font-medium rounded-md transition-colors ${
                mode === 'register' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Create Account
            </button>
          </div>

          {error && (
            <div className="mb-5 flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-sm text-rose-200">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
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

            <div>
              <label htmlFor="email" className="block text-xs font-medium text-slate-300 mb-1.5">
                Email Address
              </label>
              <input
                id="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 transition-colors"
              />
            </div>

            <div>
              <label htmlFor="password" className="block text-xs font-medium text-slate-300 mb-1.5">
                Password
              </label>
              <input
                id="password"
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Enter your password'}
                className="w-full px-3.5 py-2.5 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 transition-colors"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors mt-2"
            >
              {submitting
                ? mode === 'login'
                  ? 'Signing in...'
                  : 'Creating account...'
                : mode === 'login'
                  ? 'Sign In'
                  : `Create ${role === 'organiser' ? 'Organiser' : 'Participant'} Account`}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
