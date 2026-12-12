import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  Calendar,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  QrCode,
  RotateCcw,
  Ticket,
  Users,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  ApiError,
  apiRequest,
  formatEventDateTime,
  formatEventFee,
  getEventPhase,
  notifyRegistrationMutated,
  subscribeRegistrationMutations,
} from '../lib/api';
import { EventImage } from '../components/EventImage';
import { QrPassModal } from '../components/QrPassModal';
import type { AgendaBookmark, EventItem, RegistrationItem, ScheduleItem } from '../types';

export function EventDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user, loading: authLoading } = useAuth();
  const { notify, confirm } = useToast();
  const navigate = useNavigate();

  const [event, setEvent] = useState<EventItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const actionInFlightRef = useRef(false);
  const [showPassModal, setShowPassModal] = useState(false);
  const [bookmarkedIds, setBookmarkedIds] = useState<Set<string>>(new Set());
  const [bookmarkBusyId, setBookmarkBusyId] = useState<string | null>(null);

  const loadEvent = useCallback(async () => {
    if (!id || authLoading) return;
    try {
      setError(null);
      const data = await apiRequest<{ event: EventItem }>(`/api/events/public/${id}`);
      setEvent(data.event);
      if (user?.role === 'participant') {
        try {
          const agendaRes = await apiRequest<{ agenda: AgendaBookmark[] }>('/api/participant/agenda');
          setBookmarkedIds(new Set(agendaRes.agenda.map((a) => a.scheduleId)));
        } catch {
          // Ignore silently if agenda fetch fails
        }
      } else {
        setBookmarkedIds(new Set());
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load event details.');
    } finally {
      setLoading(false);
    }
  }, [id, authLoading, user?.id, user?.role]);

  // Wait for auth hydration so myRegistration is always loaded with the user's token on page refresh
  useEffect(() => {
    if (!authLoading) {
      void loadEvent();
    }
  }, [authLoading, loadEvent]);

  useEffect(() => {
    return subscribeRegistrationMutations((mutatedEventId) => {
      if (!mutatedEventId || mutatedEventId === id) {
        void loadEvent();
      }
    });
  }, [id, loadEvent]);

  const handleToggleBookmark = async (item: ScheduleItem) => {
    if (!item.id) return;
    if (!user) {
      navigate('/auth?mode=login');
      return;
    }
    if (user.role !== 'participant') {
      notify('info', 'Participant feature', 'Switch to a participant account to bookmark sessions to a personal agenda.');
      return;
    }

    setBookmarkBusyId(item.id);
    try {
      if (bookmarkedIds.has(item.id)) {
        await apiRequest(`/api/participant/agenda/bookmarks/${item.id}`, { method: 'DELETE' });
        setBookmarkedIds((prev) => {
          const next = new Set(prev);
          next.delete(item.id!);
          return next;
        });
        notify('info', 'Removed from personal agenda', `"${item.title}" removed.`);
      } else {
        await apiRequest('/api/participant/agenda/bookmarks', {
          method: 'POST',
          body: JSON.stringify({ scheduleId: item.id, reminderMinutes: 15, allowOverlap: false }),
        });
        setBookmarkedIds((prev) => new Set(prev).add(item.id!));
        notify('success', 'Session bookmarked', `"${item.title}" added to your personal agenda.`);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const proceed = await confirm({
          title: 'Schedule overlap detected',
          description: `${err.message} Do you still want to bookmark "${item.title}" (${item.startTime}–${item.endTime})?`,
          confirmLabel: 'Bookmark Anyway',
        });
        if (proceed) {
          try {
            await apiRequest('/api/participant/agenda/bookmarks', {
              method: 'POST',
              body: JSON.stringify({ scheduleId: item.id, reminderMinutes: 15, allowOverlap: true }),
            });
            setBookmarkedIds((prev) => new Set(prev).add(item.id!));
            notify('info', 'Bookmarked with overlap warning', `"${item.title}" flagged on your personal agenda.`);
          } catch (retryErr) {
            notify('error', 'Bookmark failed', retryErr instanceof ApiError ? retryErr.message : 'Please try again.');
          }
        }
      } else {
        notify('error', 'Bookmark failed', err instanceof ApiError ? err.message : 'Please try again.');
      }
    } finally {
      setBookmarkBusyId(null);
    }
  };

  const handleRegister = async () => {
    if (!event || actionInFlightRef.current) return;
    if (!user) {
      navigate(`/auth?mode=register`);
      return;
    }

    actionInFlightRef.current = true;
    setActionLoading(true);
    try {
      const res = await apiRequest<{ registration: RegistrationItem }>(`/api/events/${event.id}/register`, {
        method: 'POST',
      });
      if (!res?.registration?.id) {
        throw new ApiError('Registration could not be verified by the database. Please retry.', 500);
      }
      await loadEvent();
      notifyRegistrationMutated(event.id);
      if (res.registration.status === 'confirmed') {
        notify('success', 'Registration confirmed', 'Your digital QR entry pass is saved to your account.');
        setShowPassModal(true);
      } else {
        notify(
          'info',
          `Added to Waitlist (#${res.registration.waitlistPosition})`,
          'You will be automatically promoted if a confirmed seat opens.',
        );
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        await loadEvent();
        notify('info', 'Already registered', err.message);
      } else {
        notify('error', 'Registration failed', err instanceof ApiError ? err.message : 'Could not complete registration.');
      }
    } finally {
      actionInFlightRef.current = false;
      setActionLoading(false);
    }
  };

  const handleCancelRegistration = async () => {
    if (!event?.myRegistration || actionInFlightRef.current) return;
    const confirmed = await confirm({
      title: 'Cancel your registration?',
      description:
        event.myRegistration.status === 'confirmed'
          ? 'Your seat will be released immediately and your QR entry pass will be invalidated. If there is a waitlist, the next participant will be automatically promoted.'
          : 'You will be removed from the waiting list queue for this event.',
      confirmLabel: 'Cancel Registration',
      destructive: true,
    });
    if (!confirmed) return;

    actionInFlightRef.current = true;
    setActionLoading(true);
    try {
      await apiRequest(`/api/registrations/${event.myRegistration.id}/cancel`, { method: 'POST' });
      await loadEvent();
      notifyRegistrationMutated(event.id);
      notify('info', 'Registration cancelled', 'Your spot has been released.');
    } catch (err) {
      notify('error', 'Cancellation failed', err instanceof ApiError ? err.message : 'Could not cancel registration.');
    } finally {
      actionInFlightRef.current = false;
      setActionLoading(false);
    }
  };

  const backHref = user ? (user.role === 'organiser' ? '/organiser' : '/participant') : '/';

  if (loading || authLoading) {
    return (
      <div className="min-h-screen bg-[#070B14] text-slate-100 p-8">
        <div className="max-w-5xl mx-auto space-y-6 animate-pulse">
          <div className="h-6 w-32 bg-slate-800 rounded" />
          <div className="h-80 w-full bg-[#0D1322] rounded-2xl border border-slate-800" />
          <div className="h-40 w-full bg-[#0D1322] rounded-xl border border-slate-800" />
        </div>
      </div>
    );
  }

  if (error || !event) {
    return (
      <div className="min-h-screen bg-[#070B14] text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-xl border border-slate-800 bg-[#0D1322] p-8 text-center space-y-4">
          <AlertCircle className="w-8 h-8 text-rose-400 mx-auto" />
          <h1 className="text-lg font-display font-semibold text-white">{error || 'Event not found'}</h1>
          <Link
            to={backHref}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Return
          </Link>
        </div>
      </div>
    );
  }

  const deadlinePassed = new Date(event.registrationDeadline).getTime() < Date.now();
  const isPublished = event.status === 'published';
  const myReg = event.myRegistration;
  const fillPercent = Math.min(100, Math.round((event.confirmedCount / event.capacity) * 100));

  const modalReg: RegistrationItem | null = myReg
    ? {
        ...myReg,
        event: {
          id: event.id,
          title: event.title,
          venue: event.venue,
          eventDate: event.eventDate,
          registrationDeadline: event.registrationDeadline,
          category: event.category,
          status: event.status,
          imageUrl: event.imageUrl,
          organiserName: event.organiserName,
          organiserOrganization: event.organiserOrganization,
          capacity: event.capacity,
          confirmedCount: event.confirmedCount,
        },
      }
    : null;

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#070B14]/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-4">
          <Link
            to={backHref}
            className="inline-flex items-center gap-2 text-sm font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            {user ? 'Back to Dashboard' : 'Back to Home'}
          </Link>
          <Link to="/" className="text-base font-display font-bold text-white whitespace-nowrap shrink-0">
            JustEvent
          </Link>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-6 py-10 space-y-10">
        {/* Hero media + metadata */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-8 space-y-6">
            <div className="aspect-[16/9] rounded-2xl overflow-hidden border border-slate-800/80 bg-[#0D1322]">
              <EventImage src={event.imageUrl} alt={event.title} className="w-full h-full object-cover" />
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                <span className="text-indigo-400 font-medium">{event.category}</span>
                <span aria-hidden="true">·</span>
                <span
                  className={
                    getEventPhase(event) === 'ongoing'
                      ? 'text-emerald-400 font-medium capitalize'
                      : 'capitalize'
                  }
                >
                  {getEventPhase(event)}
                </span>
                <span aria-hidden="true">·</span>
                <span className="capitalize">
                  {event.eventMode === 'offline' ? 'In-Person' : event.eventMode || 'In-Person'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-slate-200 font-medium">
                  {formatEventFee(event.entryFee, event.currency)}
                </span>
                {event.isDemo && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-amber-300/90 font-medium">Demo Showcase Event</span>
                  </>
                )}
              </div>
              <h1 className="text-3xl sm:text-4xl font-display font-bold text-white tracking-tight headline-balance">
                {event.title}
              </h1>
              <p className="text-xs text-slate-400">
                Organised by <span className="text-slate-200">{event.organiserName}</span>
                {event.organiserOrganization ? ` · ${event.organiserOrganization}` : ''}
              </p>
              <p className="text-base text-slate-300 leading-relaxed whitespace-pre-line pt-2">{event.description}</p>
              {event.tags && event.tags.length > 0 && (
                <p className="text-xs text-slate-400 pt-1">
                  <span className="text-slate-500">Topics:</span>{' '}
                  <span className="text-indigo-300">{event.tags.join(' · ')}</span>
                </p>
              )}
            </div>

            {/* Chronological Interactive Event Timeline */}
            <section className="pt-8 border-t border-slate-800/80 space-y-5">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-display font-semibold text-white">Event Schedule</h2>
                <span className="text-xs font-mono text-slate-400 tabular-nums">
                  {event.schedule?.length || 0} sessions
                </span>
              </div>

              {!event.schedule || event.schedule.length === 0 ? (
                <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 text-sm text-slate-400">
                  The organiser has not published detailed schedule sessions yet.
                </div>
              ) : (
                <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800/80 bg-[#0D1322]">
                  {event.schedule.map((item, idx) => {
                    const isSaved = Boolean(item.id && bookmarkedIds.has(item.id));
                    return (
                      <div key={item.id || idx} className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                        <div className="flex flex-col sm:flex-row sm:items-start gap-4 flex-1 min-w-0">
                          <div className="sm:w-36 shrink-0 space-y-1">
                            <p className="text-sm font-mono text-indigo-300 tabular-nums">
                              {item.startTime} – {item.endTime}
                            </p>
                            {item.location && (
                              <p className="text-xs text-slate-400 inline-flex items-center gap-1">
                                <MapPin className="w-3 h-3 text-slate-500 shrink-0" />
                                <span className="truncate">{item.location}</span>
                              </p>
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <h3 className="text-sm font-semibold text-white">{item.title}</h3>
                            {item.description && (
                              <p className="text-sm text-slate-400 mt-1 leading-relaxed">{item.description}</p>
                            )}
                          </div>
                        </div>

                        {item.id && (!user || user.role === 'participant') && (
                          <button
                            type="button"
                            disabled={bookmarkBusyId === item.id}
                            onClick={() => void handleToggleBookmark(item)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 self-start ${
                              isSaved
                                ? 'text-indigo-200 border-indigo-500/50 bg-indigo-600/20 hover:bg-indigo-600/30'
                                : 'text-slate-300 border-slate-700 hover:border-indigo-500/40 hover:text-white'
                            }`}
                          >
                            {isSaved ? (
                              <>
                                <BookmarkCheck className="w-3.5 h-3.5 text-indigo-300" />
                                Saved
                              </>
                            ) : (
                              <>
                                <Bookmark className="w-3.5 h-3.5" />
                                Bookmark
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* Right registration rail */}
          <aside className="lg:col-span-4 lg:sticky lg:top-24 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 space-y-6">
            <div className="space-y-4 text-sm">
              <div className="flex items-start gap-3">
                <Calendar className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs text-slate-400">Event Date &amp; Time</p>
                  <p className="font-medium text-slate-100 tabular-nums mt-0.5">
                    {formatEventDateTime(event.eventDate)}
                  </p>
                  {event.endDate && (
                    <p className="text-xs text-slate-400 tabular-nums mt-0.5">
                      Ends {formatEventDateTime(event.endDate)}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-start gap-3">
                <MapPin className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs text-slate-400">Venue</p>
                  <p className="font-medium text-slate-100 mt-0.5">{event.venue}</p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Clock className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs text-slate-400">Registration Deadline</p>
                  <p className={`font-medium tabular-nums mt-0.5 ${deadlinePassed ? 'text-rose-400' : 'text-slate-100'}`}>
                    {formatEventDateTime(event.registrationDeadline)}
                    {deadlinePassed ? ' (Closed)' : ''}
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Users className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
                <div className="flex-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400">Seat Availability</span>
                    <span className="font-mono tabular-nums text-slate-200">
                      {event.confirmedCount} / {event.capacity}
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full transition-all ${event.availableSeats === 0 ? 'bg-amber-500' : 'bg-indigo-500'}`}
                      style={{ width: `${fillPercent}%` }}
                    />
                  </div>
                  <p className="text-xs text-slate-400 mt-1.5 tabular-nums">
                    {event.availableSeats > 0
                      ? `${event.availableSeats} confirmed seat${event.availableSeats === 1 ? '' : 's'} remaining`
                      : `Event Full · ${event.waitlistCount} on waitlist`}
                  </p>
                </div>
              </div>
            </div>

            <div className="pt-5 border-t border-slate-800/80 space-y-3">
              {myReg && myReg.status === 'confirmed' ? (
                <>
                  <div className="flex items-center gap-2 text-sm font-medium text-emerald-400">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{myReg.checkedIn ? 'Checked In' : 'Registered'}</span>
                    <span className="text-slate-500">·</span>
                    <span className="font-mono text-xs text-slate-300 tabular-nums">{myReg.registrationCode}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowPassModal(true)}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors"
                  >
                    <QrCode className="w-4 h-4" />
                    View Ticket &amp; QR Pass
                  </button>
                  {user?.role === 'participant' && (
                    <Link
                      to="/participant?tab=registrations"
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-slate-300 hover:text-white border border-slate-800 hover:border-slate-700 rounded-lg transition-colors"
                    >
                      <Ticket className="w-3.5 h-3.5" />
                      Open My Registrations
                    </Link>
                  )}
                  {!myReg.checkedIn && event.status !== 'completed' && (
                    <button
                      type="button"
                      disabled={actionLoading}
                      onClick={() => void handleCancelRegistration()}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-400 hover:text-rose-300 border border-slate-800 hover:border-rose-500/40 disabled:opacity-60 rounded-lg transition-colors"
                    >
                      {actionLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {actionLoading ? 'Cancelling...' : 'Cancel Registration'}
                    </button>
                  )}
                </>
              ) : myReg && myReg.status === 'waitlisted' ? (
                <>
                  <div className="flex items-center gap-2 text-sm font-medium text-amber-400">
                    <Clock className="w-4 h-4 shrink-0" />
                    <span className="tabular-nums">Waitlisted · Position #{myReg.waitlistPosition}</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    If a confirmed participant cancels, you will be automatically promoted and notified with your QR pass.
                  </p>
                  {user?.role === 'participant' && (
                    <Link
                      to="/participant?tab=registrations"
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-amber-200 border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 rounded-lg transition-colors"
                    >
                      <Clock className="w-3.5 h-3.5" />
                      View Waitlist Status
                    </Link>
                  )}
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => void handleCancelRegistration()}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-400 hover:text-rose-300 border border-slate-800 hover:border-rose-500/40 disabled:opacity-60 rounded-lg transition-colors"
                  >
                    {actionLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {actionLoading ? 'Updating...' : 'Leave Waitlist'}
                  </button>
                </>
              ) : !isPublished ? (
                <div className="flex items-center gap-2 text-sm text-slate-400">
                  <XCircle className="w-4 h-4 text-slate-500 shrink-0" />
                  <span>Registrations are closed ({event.status}).</span>
                </div>
              ) : deadlinePassed ? (
                <div className="flex items-center gap-2 text-sm text-rose-400">
                  <XCircle className="w-4 h-4 shrink-0" />
                  <span>Registration deadline has passed.</span>
                </div>
              ) : myReg && myReg.status === 'cancelled' ? (
                <>
                  <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
                    <XCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>Previous registration cancelled</span>
                  </div>
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => void handleRegister()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors"
                  >
                    {actionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                    {actionLoading
                      ? 'Registering...'
                      : event.availableSeats > 0
                        ? 'Register Again'
                        : 'Rejoin Waitlist'}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => void handleRegister()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors"
                >
                  {actionLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                  {actionLoading
                    ? 'Registering...'
                    : !user
                      ? 'Sign Up to Register'
                      : event.availableSeats > 0
                        ? 'Register Now'
                        : 'Event Full · Join Waitlist'}
                </button>
              )}
            </div>
          </aside>
        </div>
      </main>

      {showPassModal && modalReg && user && (
        <QrPassModal registration={modalReg} participantName={user.fullName} onClose={() => setShowPassModal(false)} />
      )}
    </div>
  );
}
