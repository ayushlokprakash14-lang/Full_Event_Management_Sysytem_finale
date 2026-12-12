import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  Award,
  Bell,
  Bookmark,
  Calendar,
  CheckCircle2,
  Clock,
  Compass,
  Loader2,
  MapPin,
  Megaphone,
  MessageSquare,
  PackageSearch,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Ticket,
  Users,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  ApiError,
  apiRequest,
  EVENT_CATEGORIES,
  formatEventDate,
  formatEventDateTime,
  formatEventFee,
  formatRelativeTime,
  getEventPhase,
  notifyRegistrationMutated,
  subscribeRegistrationMutations,
} from '../lib/api';
import { DashboardLayout, type SidebarNavItem } from '../components/DashboardLayout';
import { EventImage } from '../components/EventImage';
import { QrPassModal } from '../components/QrPassModal';
import { CertificateModal } from '../components/CertificateModal';
import { AgendaPanel } from '../components/participant/AgendaPanel';
import { NetworkingPanel } from '../components/participant/NetworkingPanel';
import { FeedbackPanel } from '../components/participant/FeedbackPanel';
import { LostFoundPanel } from '../components/participant/LostFoundPanel';
import type { AnnouncementItem, CertificateItem, EventItem, NotificationItem, RegistrationItem } from '../types';

type ParticipantTab =
  | 'discover'
  | 'registrations'
  | 'agenda'
  | 'networking'
  | 'feedback'
  | 'lost_found'
  | 'announcements'
  | 'certificates';

const VALID_TABS: ParticipantTab[] = [
  'discover',
  'registrations',
  'agenda',
  'networking',
  'feedback',
  'lost_found',
  'announcements',
  'certificates',
];

export function ParticipantDashboard() {
  const { user, loading: authLoading } = useAuth();
  const { notify, confirm } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const tabParam = searchParams.get('tab') as ParticipantTab | null;
  const initialTab: ParticipantTab = tabParam && VALID_TABS.includes(tabParam) ? tabParam : 'discover';

  const [activeTab, setActiveTab] = useState<ParticipantTab>(initialTab);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [registrations, setRegistrations] = useState<RegistrationItem[]>([]);
  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [certificates, setCertificates] = useState<CertificateItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedPhase, setSelectedPhase] = useState<'all' | 'upcoming' | 'ongoing' | 'completed'>('all');
  const [selectedMode, setSelectedMode] = useState<'all' | 'offline' | 'online' | 'hybrid'>('all');
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const inFlightRef = useRef<Set<string>>(new Set());

  const [activePassReg, setActivePassReg] = useState<RegistrationItem | null>(null);
  const [activeCertificate, setActiveCertificate] = useState<CertificateItem | null>(null);

  useEffect(() => {
    if (tabParam && VALID_TABS.includes(tabParam) && tabParam !== activeTab) {
      setActiveTab(tabParam);
    }
  }, [tabParam, activeTab]);

  const handleSelectTab = (id: string) => {
    const nextTab = (VALID_TABS.includes(id as ParticipantTab) ? id : 'discover') as ParticipantTab;
    setActiveTab(nextTab);
    if (nextTab === 'discover') {
      searchParams.delete('tab');
      setSearchParams(searchParams, { replace: true });
    } else {
      setSearchParams({ tab: nextTab }, { replace: true });
    }
  };

  const loadAllData = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (authLoading) return;
      if (!user) {
        setEvents([]);
        setRegistrations([]);
        setAnnouncements([]);
        setNotifications([]);
        setCertificates([]);
        setLoading(false);
        return;
      }

      if (opts?.silent) {
        setRefreshing(true);
      } else {
        setLoadError(null);
      }

      try {
        const [evRes, regRes, annRes, notifRes, certRes] = await Promise.all([
          apiRequest<{ events: EventItem[] }>('/api/events/public'),
          apiRequest<{ registrations: RegistrationItem[] }>('/api/registrations/mine'),
          apiRequest<{ announcements: AnnouncementItem[] }>('/api/participant/announcements'),
          apiRequest<{ notifications: NotificationItem[] }>('/api/participant/notifications'),
          apiRequest<{ certificates: CertificateItem[] }>('/api/participant/certificates'),
        ]);

        // Deduplicate registrations defensively by eventId (most recent wins)
        const dedupedRegs: RegistrationItem[] = [];
        const seenEvents = new Set<string>();
        for (const r of regRes.registrations) {
          if (!seenEvents.has(r.eventId)) {
            seenEvents.add(r.eventId);
            dedupedRegs.push(r);
          }
        }

        setEvents(evRes.events);
        setRegistrations(dedupedRegs);
        setAnnouncements(annRes.announcements);
        setNotifications(notifRes.notifications);
        setCertificates(certRes.certificates);
        setLoadError(null);
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : 'Unable to load your registrations and events.';
        setLoadError(msg);
        notify('error', 'Failed to refresh data', msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [authLoading, user, notify],
  );

  // Wait for auth hydration and re-fetch whenever the signed-in user changes
  useEffect(() => {
    if (!authLoading) {
      void loadAllData();
    }
  }, [authLoading, user?.id, loadAllData]);

  // Keep Dashboard synced if a registration or cancellation happened on EventDetailPage or elsewhere
  useEffect(() => {
    return subscribeRegistrationMutations(() => {
      void loadAllData({ silent: true });
    });
  }, [loadAllData]);

  const unreadNotifications = useMemo(() => notifications.filter((n) => !n.isRead), [notifications]);

  // Authoritative lookup map from database-backed My Registrations
  const registrationsByEventId = useMemo(() => {
    const map = new Map<string, RegistrationItem>();
    for (const reg of registrations) {
      map.set(reg.eventId, reg);
    }
    return map;
  }, [registrations]);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      if (selectedCategory !== 'All' && ev.category !== selectedCategory) return false;
      if (selectedPhase !== 'all' && getEventPhase(ev) !== selectedPhase) return false;
      if (selectedMode !== 'all' && (ev.eventMode || 'offline') !== selectedMode) return false;
      if (!q) return true;
      return (
        ev.title.toLowerCase().includes(q) ||
        ev.description.toLowerCase().includes(q) ||
        ev.venue.toLowerCase().includes(q) ||
        ev.organiserName.toLowerCase().includes(q) ||
        (ev.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [events, searchQuery, selectedCategory, selectedPhase, selectedMode]);

  const activeRegistrations = useMemo(
    () => registrations.filter((r) => r.status === 'confirmed' || r.status === 'waitlisted'),
    [registrations],
  );

  const groupedRegistrations = useMemo(() => {
    const upcoming: RegistrationItem[] = [];
    const completed: RegistrationItem[] = [];
    const cancelled: RegistrationItem[] = [];

    for (const reg of registrations) {
      if (reg.status === 'cancelled') {
        cancelled.push(reg);
        continue;
      }
      const evStatus = reg.event?.status;
      const isPastCompleted =
        evStatus === 'completed' ||
        (reg.event?.eventDate &&
          getEventPhase({ status: evStatus || 'published', eventDate: reg.event.eventDate }) === 'completed');

      if (isPastCompleted) {
        completed.push(reg);
      } else {
        upcoming.push(reg);
      }
    }

    return { upcoming, completed, cancelled };
  }, [registrations]);

  const markBusy = (key: string, busy: boolean) => {
    if (busy) {
      inFlightRef.current.add(key);
    } else {
      inFlightRef.current.delete(key);
    }
    setBusyIds(new Set(inFlightRef.current));
  };

  const handleRegister = async (event: EventItem) => {
    if (inFlightRef.current.has(event.id)) return;
    markBusy(event.id, true);

    try {
      const res = await apiRequest<{ registration: RegistrationItem }>(`/api/events/${event.id}/register`, {
        method: 'POST',
      });

      if (!res?.registration?.id) {
        throw new ApiError('Registration could not be verified by the database. Please retry.', 500);
      }

      // Immediately re-fetch authoritative database state before announcing success
      await loadAllData({ silent: true });
      notifyRegistrationMutated(event.id);

      if (res.registration.status === 'confirmed') {
        notify('success', 'Registration confirmed', `QR pass ${res.registration.registrationCode} is saved to your account.`);
        const hydrated: RegistrationItem = {
          ...res.registration,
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
            confirmedCount: Math.min(event.capacity, event.confirmedCount + 1),
          },
        };
        setActivePassReg(hydrated);
      } else {
        notify(
          'info',
          `Joined waitlist at #${res.registration.waitlistPosition}`,
          'We will notify you automatically if a seat opens up.',
        );
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // Sync UI immediately with the existing DB registration
        await loadAllData({ silent: true });
        notify('info', 'Already registered', err.message);
      } else {
        notify('error', 'Registration failed', err instanceof ApiError ? err.message : 'Please try again.');
      }
    } finally {
      markBusy(event.id, false);
    }
  };

  const handleRegisterAgain = async (reg: RegistrationItem) => {
    const matchingEvent = events.find((e) => e.id === reg.eventId);
    if (matchingEvent) {
      await handleRegister(matchingEvent);
      return;
    }

    if (inFlightRef.current.has(reg.eventId)) return;
    markBusy(reg.eventId, true);
    try {
      const res = await apiRequest<{ registration: RegistrationItem }>(`/api/events/${reg.eventId}/register`, {
        method: 'POST',
      });
      if (!res?.registration?.id) {
        throw new ApiError('Registration could not be verified by the database.', 500);
      }
      await loadAllData({ silent: true });
      notifyRegistrationMutated(reg.eventId);
      notify(
        'success',
        res.registration.status === 'confirmed' ? 'Re-registration confirmed' : `Joined waitlist (#${res.registration.waitlistPosition})`,
        res.registration.status === 'confirmed'
          ? `Your seat and QR pass ${res.registration.registrationCode} are active again.`
          : 'You are back on the automated waitlist.',
      );
    } catch (err) {
      notify('error', 'Could not register again', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      markBusy(reg.eventId, false);
    }
  };

  const handleCancel = async (reg: RegistrationItem) => {
    if (inFlightRef.current.has(reg.id) || inFlightRef.current.has(reg.eventId)) return;

    const confirmed = await confirm({
      title: `Cancel registration for ${reg.event?.title || 'this event'}?`,
      description:
        reg.status === 'confirmed'
          ? 'Your seat will be released immediately and your QR pass invalidated. Waitlisted participants will be automatically promoted in queue order.'
          : 'You will be removed from the waitlist queue.',
      confirmLabel: 'Cancel Registration',
      destructive: true,
    });
    if (!confirmed) return;

    markBusy(reg.id, true);
    try {
      await apiRequest(`/api/registrations/${reg.id}/cancel`, { method: 'POST' });
      await loadAllData({ silent: true });
      notifyRegistrationMutated(reg.eventId);
      notify('info', 'Registration cancelled', 'Your seat status has been updated across all views.');
    } catch (err) {
      notify('error', 'Could not cancel', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      markBusy(reg.id, false);
    }
  };

  const handleMarkNotificationsRead = async () => {
    try {
      await apiRequest('/api/participant/notifications/read', { method: 'POST' });
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    } catch {
      // Ignore silently
    }
  };

  const navItems: SidebarNavItem[] = [
    { id: 'discover', label: 'Discover Events', icon: Compass, count: events.length },
    { id: 'registrations', label: 'My Registrations', icon: Ticket, count: activeRegistrations.length },
    { id: 'agenda', label: 'Personal Agenda', icon: Bookmark },
    { id: 'networking', label: 'Networking', icon: Users },
    { id: 'feedback', label: 'Event Feedback', icon: MessageSquare },
    { id: 'lost_found', label: 'Lost & Found', icon: PackageSearch },
    { id: 'announcements', label: 'Announcements', icon: Megaphone, count: announcements.length },
    { id: 'certificates', label: 'Certificates', icon: Award, count: certificates.length },
  ];

  const sectionTitles: Record<ParticipantTab, string> = {
    discover: 'Discover Events',
    registrations: 'My Registrations & QR Passes',
    agenda: 'Personalised Event Schedule',
    networking: 'Attendee Networking',
    feedback: 'Post-Event Feedback',
    lost_found: 'Lost & Found Desk',
    announcements: 'Announcement Centre',
    certificates: 'Participation Certificates',
  };

  const renderRegistrationCard = (reg: RegistrationItem) => {
    const matchingCert = certificates.find((c) => c.registrationId === reg.id || c.eventId === reg.eventId);
    const evDeadlineOpen = reg.event?.registrationDeadline
      ? new Date(reg.event.registrationDeadline).getTime() > Date.now()
      : false;
    const canRegisterAgain = reg.status === 'cancelled' && reg.event?.status === 'published' && evDeadlineOpen;
    const isCancelling = busyIds.has(reg.id);
    const isReRegistering = busyIds.has(reg.eventId);

    return (
      <div
        key={reg.id}
        className="p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5"
      >
        <div className="space-y-2 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {reg.status === 'confirmed' && (
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-400">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {reg.checkedIn ? 'Checked In' : 'Confirmed'}
              </span>
            )}
            {reg.status === 'waitlisted' && (
              <span className="inline-flex items-center gap-1.5 font-medium text-amber-400 tabular-nums">
                <Clock className="w-3.5 h-3.5" />
                Waitlisted · Queue Position #{reg.waitlistPosition}
              </span>
            )}
            {reg.status === 'cancelled' && (
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-400">
                <XCircle className="w-3.5 h-3.5" />
                Cancelled
              </span>
            )}
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="font-mono text-slate-400 tabular-nums">{reg.registrationCode}</span>
            {reg.checkedInAt && (
              <>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="text-slate-400 tabular-nums">
                  Scanned {formatEventDateTime(reg.checkedInAt)}
                </span>
              </>
            )}
          </div>

          <Link
            to={`/events/${reg.eventId}`}
            className="block text-base font-display font-semibold text-white hover:text-indigo-300 transition-colors"
          >
            {reg.event?.title || 'Event'}
          </Link>

          {reg.event && (
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400">
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <Calendar className="w-3.5 h-3.5 text-slate-500" />
                {formatEventDateTime(reg.event.eventDate)}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-slate-500" />
                {reg.event.venue}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {reg.status === 'confirmed' && reg.qrToken && (
            <button
              type="button"
              onClick={() => setActivePassReg(reg)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <QrCode className="w-4 h-4" />
              View Ticket
            </button>
          )}

          {matchingCert && (
            <button
              type="button"
              onClick={() => setActiveCertificate(matchingCert)}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Award className="w-4 h-4" />
              Certificate
            </button>
          )}

          {canRegisterAgain && (
            <button
              type="button"
              disabled={isReRegistering}
              onClick={() => void handleRegisterAgain(reg)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {isReRegistering ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" />
              )}
              {isReRegistering ? 'Registering...' : 'Register Again'}
            </button>
          )}

          {reg.status !== 'cancelled' && !reg.checkedIn && reg.event?.status !== 'completed' && (
            <button
              type="button"
              disabled={isCancelling}
              onClick={() => void handleCancel(reg)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-400 hover:text-rose-300 border border-slate-800 hover:border-rose-500/40 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {isCancelling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {isCancelling
                ? 'Cancelling...'
                : reg.status === 'waitlisted'
                  ? 'Leave Waitlist'
                  : 'Cancel Registration'}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <DashboardLayout
      portalLabel="Participant Portal"
      sectionTitle={sectionTitles[activeTab]}
      navItems={navItems}
      activeTab={activeTab}
      onSelectTab={handleSelectTab}
    >
      {/* Persistent error banner with retry if data fetch failed */}
      {loadError && (
        <div className="mb-6 rounded-xl border border-rose-500/40 bg-rose-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-rose-100">Could not sync registrations from the database</p>
              <p className="text-xs text-rose-200/90 leading-relaxed">{loadError}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadAllData()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-rose-100 border border-rose-500/40 hover:bg-rose-500/20 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Retry
          </button>
        </div>
      )}

      {/* In-App Notifications Banner (Waitlist Promotions & Urgent Updates) */}
      {unreadNotifications.length > 0 && (
        <div className="mb-6 rounded-xl border border-indigo-500/40 bg-indigo-950/25 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Bell className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-white">{unreadNotifications[0].title}</p>
              <p className="text-xs text-slate-300 leading-relaxed">{unreadNotifications[0].message}</p>
              {unreadNotifications.length > 1 && (
                <p className="text-xs text-indigo-300">
                  +{unreadNotifications.length - 1} more unread notification{unreadNotifications.length > 2 ? 's' : ''}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={handleMarkNotificationsRead}
            className="px-3 py-1.5 text-xs font-medium text-indigo-200 hover:text-white border border-indigo-500/40 rounded-lg hover:bg-indigo-600/20 transition-colors whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            Mark as Read
          </button>
        </div>
      )}

      {/* TAB 1: DISCOVER EVENTS */}
      {activeTab === 'discover' && (
        <div className="space-y-6">
          <div className="space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search events by title, tag, organiser, or venue..."
                  className="w-full pl-10 pr-4 py-2.5 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 transition-colors"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 p-1 bg-[#0D1322] border border-slate-800 rounded-lg">
                  {(
                    [
                      ['all', 'All Dates'],
                      ['upcoming', 'Upcoming'],
                      ['ongoing', 'Ongoing'],
                      ['completed', 'Completed'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setSelectedPhase(val)}
                      className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        selectedPhase === val ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <select
                  aria-label="Filter by event format"
                  value={selectedMode}
                  onChange={(e) => setSelectedMode(e.target.value as 'all' | 'offline' | 'online' | 'hybrid')}
                  className="px-3 py-2 text-xs bg-[#0D1322] border border-slate-800 rounded-lg text-slate-200 focus:outline-none focus:border-indigo-500"
                >
                  <option value="all">All Formats</option>
                  <option value="offline">In-Person</option>
                  <option value="online">Online</option>
                  <option value="hybrid">Hybrid</option>
                </select>
              </div>
            </div>

            <div className="flex items-center gap-1 p-1 bg-[#0D1322] border border-slate-800 rounded-lg overflow-x-auto">
              {['All', ...EVENT_CATEGORIES].map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    selectedCategory === cat
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {loading || authLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <div key={i} className="h-96 rounded-xl border border-slate-800 bg-[#0D1322] animate-pulse" />
              ))}
            </div>
          ) : filteredEvents.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center space-y-2">
              <p className="text-base font-medium text-white">No matching events found</p>
              <p className="text-sm text-slate-400">Try clearing your search query or adjusting the category or date filter.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {filteredEvents.map((ev) => {
                // Single database source of truth across Discover Events & My Registrations
                const reg = registrationsByEventId.get(ev.id) ?? ev.myRegistration ?? null;
                const deadlinePassed = new Date(ev.registrationDeadline).getTime() < Date.now();
                const isPublished = ev.status === 'published';
                const phase = getEventPhase(ev);
                const isBusy = busyIds.has(ev.id);

                return (
                  <article
                    key={ev.id}
                    className="rounded-xl border border-slate-800/80 bg-[#0D1322] overflow-hidden flex flex-col"
                  >
                    <Link to={`/events/${ev.id}`} className="block aspect-[16/10] bg-[#111827] overflow-hidden">
                      <EventImage
                        src={ev.imageUrl}
                        alt={ev.title}
                        className="w-full h-full object-cover hover:scale-[1.02] transition-transform duration-300"
                      />
                    </Link>

                    <div className="p-5 flex-1 flex flex-col justify-between gap-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                          <span className="text-indigo-400 font-medium">{ev.category}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{formatEventDate(ev.eventDate)}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              phase === 'ongoing'
                                ? 'text-emerald-400 font-medium'
                                : phase === 'completed'
                                  ? 'text-slate-500'
                                  : 'text-slate-300'
                            }
                          >
                            {phase === 'ongoing' ? 'Ongoing' : phase === 'completed' ? 'Completed' : formatEventFee(ev.entryFee, ev.currency)}
                          </span>
                          {ev.isDemo && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-500">Demo</span>
                            </>
                          )}
                        </div>

                        <Link to={`/events/${ev.id}`} className="block mt-2">
                          <h2 className="text-base font-display font-semibold text-white hover:text-indigo-300 transition-colors leading-snug">
                            {ev.title}
                          </h2>
                        </Link>
                        <p className="text-xs text-slate-400 mt-1.5 line-clamp-2 leading-relaxed">{ev.description}</p>

                        <div className="mt-3 flex items-center justify-between gap-2 text-xs text-slate-400">
                          <span className="flex items-center gap-1.5 min-w-0">
                            <MapPin className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            <span className="truncate">{ev.venue}</span>
                          </span>
                          <span className="font-mono tabular-nums text-slate-300 shrink-0">
                            {ev.availableSeats > 0
                              ? `${ev.availableSeats} open`
                              : ev.waitlistCount > 0
                                ? `Full · ${ev.waitlistCount} waitlisted`
                                : 'Event Full'}
                          </span>
                        </div>

                        <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-500 capitalize">
                          <span>{ev.eventMode === 'offline' ? 'In-Person' : ev.eventMode || 'In-Person'}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatEventFee(ev.entryFee, ev.currency)}</span>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{ev.organiserName}</span>
                        </div>
                      </div>

                      <div className="pt-4 border-t border-slate-800/80 flex items-center justify-between gap-3">
                        <Link
                          to={`/events/${ev.id}`}
                          className="text-xs font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
                        >
                          Details &amp; Schedule
                        </Link>

                        {reg && reg.status === 'confirmed' ? (
                          <button
                            type="button"
                            onClick={() =>
                              setActivePassReg({
                                ...reg,
                                event: {
                                  id: ev.id,
                                  title: ev.title,
                                  venue: ev.venue,
                                  eventDate: ev.eventDate,
                                  registrationDeadline: ev.registrationDeadline,
                                  category: ev.category,
                                  status: ev.status,
                                  imageUrl: ev.imageUrl,
                                  organiserName: ev.organiserName,
                                  organiserOrganization: ev.organiserOrganization,
                                  capacity: ev.capacity,
                                  confirmedCount: ev.confirmedCount,
                                },
                              })
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-300 border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 rounded-lg transition-colors whitespace-nowrap shrink-0"
                          >
                            <QrCode className="w-3.5 h-3.5" />
                            Registered · View Ticket
                          </button>
                        ) : reg && reg.status === 'waitlisted' ? (
                          <button
                            type="button"
                            onClick={() => handleSelectTab('registrations')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-300 border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 rounded-lg transition-colors whitespace-nowrap shrink-0 tabular-nums"
                          >
                            <Clock className="w-3.5 h-3.5" />
                            Waitlist #{reg.waitlistPosition}
                          </button>
                        ) : !isPublished || deadlinePassed ? (
                          <span className="text-xs text-slate-500 capitalize">
                            {deadlinePassed ? 'Deadline passed' : ev.status}
                          </span>
                        ) : reg && reg.status === 'cancelled' ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRegister(ev)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                          >
                            {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            {isBusy
                              ? 'Registering...'
                              : ev.availableSeats > 0
                                ? 'Register Again'
                                : 'Rejoin Waitlist'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRegister(ev)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                          >
                            {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            {isBusy
                              ? 'Registering...'
                              : ev.availableSeats > 0
                                ? 'Register Now'
                                : 'Join Waitlist'}
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: MY REGISTRATIONS & QR PASSES */}
      {activeTab === 'registrations' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-400">
              Showing confirmed, waitlisted, and cancelled registrations synced with your account.
            </p>
            <button
              type="button"
              disabled={refreshing || loading}
              onClick={() => void loadAllData({ silent: true })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white border border-slate-800 hover:border-slate-700 disabled:opacity-60 rounded-lg transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? 'Syncing...' : 'Refresh'}
            </button>
          </div>

          {loading || authLoading ? (
            <div className="space-y-4">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-28 rounded-xl border border-slate-800 bg-[#0D1322] animate-pulse" />
              ))}
            </div>
          ) : registrations.length === 0 && !loadError ? (
            <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center space-y-4">
              <Ticket className="w-8 h-8 text-slate-500 mx-auto" />
              <div>
                <p className="text-base font-medium text-white">No registrations yet</p>
                <p className="text-sm text-slate-400 mt-1">
                  Discover upcoming events to reserve your seat and generate a digital QR entry pass.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleSelectTab('discover')}
                className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors"
              >
                Explore Events
              </button>
            </div>
          ) : (
            <div className="space-y-8">
              {/* Section 1: Upcoming & Active */}
              {groupedRegistrations.upcoming.length > 0 && (
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-display font-semibold text-white">
                      Upcoming &amp; Active ({groupedRegistrations.upcoming.length})
                    </h2>
                  </div>
                  <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800/80 bg-[#0D1322]">
                    {groupedRegistrations.upcoming.map(renderRegistrationCard)}
                  </div>
                </section>
              )}

              {/* Section 2: Completed Events */}
              {groupedRegistrations.completed.length > 0 && (
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-display font-semibold text-slate-200">
                      Completed Events ({groupedRegistrations.completed.length})
                    </h2>
                  </div>
                  <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800/80 bg-[#0D1322]">
                    {groupedRegistrations.completed.map(renderRegistrationCard)}
                  </div>
                </section>
              )}

              {/* Section 3: Cancelled Registrations */}
              {groupedRegistrations.cancelled.length > 0 && (
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-display font-semibold text-slate-400">
                      Cancelled Registrations ({groupedRegistrations.cancelled.length})
                    </h2>
                  </div>
                  <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800/80 bg-[#0D1322]/80">
                    {groupedRegistrations.cancelled.map(renderRegistrationCard)}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: PERSONALISED AGENDA */}
      {activeTab === 'agenda' && <AgendaPanel />}

      {/* TAB 4: ATTENDEE NETWORKING */}
      {activeTab === 'networking' && <NetworkingPanel />}

      {/* TAB 5: POST-EVENT FEEDBACK */}
      {activeTab === 'feedback' && <FeedbackPanel registrations={registrations} />}

      {/* TAB 6: LOST & FOUND */}
      {activeTab === 'lost_found' && <LostFoundPanel events={events} />}

      {/* TAB 7: ANNOUNCEMENT CENTRE */}
      {activeTab === 'announcements' && (
        <div className="space-y-4">
          {announcements.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center space-y-2">
              <Megaphone className="w-8 h-8 text-slate-500 mx-auto" />
              <p className="text-base font-medium text-white">No announcements yet</p>
              <p className="text-sm text-slate-400">
                Updates published by organisers for your registered events will appear here in real time.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800/80 bg-[#0D1322]">
              {announcements.map((ann) => (
                <article key={ann.id} className="p-6 space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                    <span
                      className={`font-medium capitalize ${
                        ann.priority === 'urgent'
                          ? 'text-rose-400'
                          : ann.priority === 'update'
                            ? 'text-amber-400'
                            : 'text-indigo-400'
                      }`}
                    >
                      {ann.priority === 'urgent' ? 'Urgent Notice' : ann.priority === 'update' ? 'Schedule Update' : 'Announcement'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <Link to={`/events/${ann.eventId}`} className="text-slate-300 hover:text-white transition-colors">
                      {ann.eventTitle}
                    </Link>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{formatRelativeTime(ann.createdAt)}</span>
                  </div>
                  <h3 className="text-base font-semibold text-white">{ann.title}</h3>
                  <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-line">{ann.message}</p>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 8: CERTIFICATES */}
      {activeTab === 'certificates' && (
        <div className="space-y-4">
          {certificates.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center space-y-2">
              <Award className="w-8 h-8 text-slate-500 mx-auto" />
              <p className="text-base font-medium text-white">No participation certificates yet</p>
              <p className="text-sm text-slate-400 max-w-md mx-auto">
                Verified PDF certificates are issued once your QR entry pass is scanned or authorised by the event organiser.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {certificates.map((cert) => (
                <div
                  key={cert.id}
                  className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                      <span className="text-emerald-400 font-medium">Verified Attendance</span>
                      <span className="font-mono tabular-nums">{cert.certificateCode}</span>
                    </div>
                    <h3 className="text-lg font-display font-semibold text-white">{cert.eventTitle}</h3>
                    <p className="text-xs text-slate-400 tabular-nums">
                      {formatEventDate(cert.eventDate)} · {cert.venue}
                    </p>
                    <p className="text-xs text-slate-500">
                      Organised by {cert.organiserName}
                      {cert.organiserOrganization ? ` (${cert.organiserOrganization})` : ''}
                    </p>
                  </div>
                  <div className="pt-4 border-t border-slate-800/80 flex items-center justify-between gap-3">
                    <Link
                      to={`/verify/${cert.certificateCode}`}
                      className="text-xs font-medium text-slate-400 hover:text-indigo-300 transition-colors"
                    >
                      Verify Credential
                    </Link>
                    <button
                      type="button"
                      onClick={() => setActiveCertificate(cert)}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors"
                    >
                      <Award className="w-4 h-4" />
                      Download PDF / PNG
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activePassReg && user && (
        <QrPassModal
          registration={activePassReg}
          participantName={user.fullName}
          onClose={() => setActivePassReg(null)}
        />
      )}

      {activeCertificate && (
        <CertificateModal certificate={activeCertificate} onClose={() => setActiveCertificate(null)} />
      )}
    </DashboardLayout>
  );
}
