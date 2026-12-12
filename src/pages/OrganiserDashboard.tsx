import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  Award,
  BarChart3,
  Calendar,
  CheckCircle2,
  Clock,
  Edit3,
  ExternalLink,
  FileText,
  Megaphone,
  PackageSearch,
  Plus,
  QrCode,
  Search,
  Send,
  Trash2,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import { useToast } from '../context/ToastContext';
import { ApiError, apiRequest, formatEventDate, formatEventDateTime, formatRelativeTime } from '../lib/api';
import { DashboardLayout, type SidebarNavItem } from '../components/DashboardLayout';
import { EventImage } from '../components/EventImage';
import { EventFormModal } from '../components/organiser/EventFormModal';
import { QrScannerPanel } from '../components/organiser/QrScannerPanel';
import { AnalyticsPanel } from '../components/organiser/AnalyticsPanel';
import { NoShowPredictionPanel } from '../components/organiser/NoShowPredictionPanel';
import { ImpactReportPanel } from '../components/organiser/ImpactReportPanel';
import { BudgetTrackerPanel } from '../components/organiser/BudgetTrackerPanel';
import { LostFoundModerationPanel } from '../components/organiser/LostFoundModerationPanel';
import { CertificatesManagerPanel } from '../components/organiser/CertificatesManagerPanel';
import type { AnnouncementItem, AnnouncementPriority, EventItem, EventStatus, RegistrationItem } from '../types';

type OrganiserTab =
  | 'events'
  | 'registrations'
  | 'scanner'
  | 'analytics'
  | 'noshow'
  | 'impact'
  | 'budget'
  | 'lost_found'
  | 'certificates'
  | 'announcements';

export function OrganiserDashboard() {
  const { notify, confirm } = useToast();

  const [activeTab, setActiveTab] = useState<OrganiserTab>('events');
  const [events, setEvents] = useState<EventItem[]>([]);
  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [attendees, setAttendees] = useState<RegistrationItem[]>([]);
  const [attendeeSearch, setAttendeeSearch] = useState('');
  const [attendeeStatusFilter, setAttendeeStatusFilter] = useState<'all' | 'confirmed' | 'waitlisted' | 'checked_in'>('all');
  const [loading, setLoading] = useState(true);
  const [loadingAttendees, setLoadingAttendees] = useState(false);

  const [showEventModal, setShowEventModal] = useState(false);
  const [editingEvent, setEditingEvent] = useState<EventItem | null>(null);
  const [includeDemo, setIncludeDemo] = useState(true);

  // Announcement composer state
  const [annEventId, setAnnEventId] = useState('');
  const [annTitle, setAnnTitle] = useState('');
  const [annMessage, setAnnMessage] = useState('');
  const [annPriority, setAnnPriority] = useState<AnnouncementPriority>('info');
  const [publishingAnn, setPublishingAnn] = useState(false);

  const loadEventsAndAnnouncements = useCallback(async () => {
    try {
      const [evRes, annRes] = await Promise.all([
        apiRequest<{ events: EventItem[] }>(`/api/organiser/events${includeDemo ? '?includeDemo=true' : ''}`),
        apiRequest<{ announcements: AnnouncementItem[] }>('/api/organiser/announcements'),
      ]);
      setEvents(evRes.events);
      setAnnouncements(annRes.announcements);

      setSelectedEventId((prev) => {
        if (prev && evRes.events.some((e) => e.id === prev)) return prev;
        return evRes.events[0]?.id || '';
      });
      const ownEvents = evRes.events.filter((e) => !e.isDemo);
      setAnnEventId((prev) => {
        if (prev && ownEvents.some((e) => e.id === prev)) return prev;
        return ownEvents[0]?.id || '';
      });
    } catch (err) {
      notify('error', 'Failed to load workspace', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setLoading(false);
    }
  }, [notify, includeDemo]);

  const loadAttendees = useCallback(async (eventId: string) => {
    if (!eventId) {
      setAttendees([]);
      return;
    }
    setLoadingAttendees(true);
    try {
      const res = await apiRequest<{ registrations: RegistrationItem[] }>(
        `/api/organiser/events/${eventId}/registrations`,
      );
      setAttendees(res.registrations);
    } catch (err) {
      notify('error', 'Failed to load attendees', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setLoadingAttendees(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadEventsAndAnnouncements();
  }, [loadEventsAndAnnouncements]);

  useEffect(() => {
    if (selectedEventId && (activeTab === 'registrations' || activeTab === 'scanner')) {
      void loadAttendees(selectedEventId);
    }
  }, [selectedEventId, activeTab, loadAttendees]);

  const filteredAttendees = useMemo(() => {
    const q = attendeeSearch.trim().toLowerCase();
    return attendees.filter((reg) => {
      if (attendeeStatusFilter === 'confirmed' && reg.status !== 'confirmed') return false;
      if (attendeeStatusFilter === 'waitlisted' && reg.status !== 'waitlisted') return false;
      if (attendeeStatusFilter === 'checked_in' && !reg.checkedIn) return false;
      if (!q) return true;
      return (
        (reg.participantName || '').toLowerCase().includes(q) ||
        (reg.participantEmail || '').toLowerCase().includes(q) ||
        reg.registrationCode.toLowerCase().includes(q)
      );
    });
  }, [attendees, attendeeSearch, attendeeStatusFilter]);

  const handleStatusChange = async (event: EventItem, nextStatus: EventStatus) => {
    if (nextStatus === 'cancelled' || nextStatus === 'completed') {
      const ok = await confirm({
        title: nextStatus === 'cancelled' ? `Cancel "${event.title}"?` : `Mark "${event.title}" as Completed?`,
        description:
          nextStatus === 'cancelled'
            ? 'All registered and waitlisted participants will be notified immediately and new registrations will close.'
            : 'Registrations will close and the Event Health Score will switch to completed attendance evaluation.',
        confirmLabel: nextStatus === 'cancelled' ? 'Cancel Event' : 'Mark Completed',
        destructive: nextStatus === 'cancelled',
      });
      if (!ok) return;
    }

    try {
      await apiRequest(`/api/organiser/events/${event.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadEventsAndAnnouncements();
      notify('success', `Event ${nextStatus}`, `"${event.title}" is now ${nextStatus}.`);
    } catch (err) {
      notify('error', 'Status update failed', err instanceof ApiError ? err.message : 'Please try again.');
    }
  };

  const handleDeleteDraft = async (event: EventItem) => {
    const ok = await confirm({
      title: `Delete draft "${event.title}"?`,
      description: 'This permanently deletes the unpublished draft and its schedule items.',
      confirmLabel: 'Delete Draft',
      destructive: true,
    });
    if (!ok) return;

    try {
      await apiRequest(`/api/organiser/events/${event.id}`, { method: 'DELETE' });
      await loadEventsAndAnnouncements();
      notify('info', 'Draft deleted', `"${event.title}" has been removed.`);
    } catch (err) {
      notify('error', 'Delete failed', err instanceof ApiError ? err.message : 'Only drafts can be deleted.');
    }
  };

  const handleQuickCheckIn = async (reg: RegistrationItem) => {
    try {
      await apiRequest(`/api/organiser/events/${reg.eventId}/checkin`, {
        method: 'POST',
        body: JSON.stringify({ lookup: reg.registrationCode }),
      });
      notify('success', 'Attendee Checked In', `${reg.participantName} verified (${reg.registrationCode}).`);
      await Promise.all([loadAttendees(reg.eventId), loadEventsAndAnnouncements()]);
    } catch (err) {
      notify('error', 'Check-in rejected', err instanceof ApiError ? err.message : 'Unable to check in attendee.');
    }
  };

  const handlePublishAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!annEventId) return;
    setPublishingAnn(true);
    try {
      await apiRequest(`/api/organiser/events/${annEventId}/announcements`, {
        method: 'POST',
        body: JSON.stringify({ title: annTitle, message: annMessage, priority: annPriority }),
      });
      setAnnTitle('');
      setAnnMessage('');
      setAnnPriority('info');
      await loadEventsAndAnnouncements();
      notify('success', 'Announcement published', 'Registered participants can now read this update.');
    } catch (err) {
      notify('error', 'Failed to publish', err instanceof ApiError ? err.message : 'Please check your input.');
    } finally {
      setPublishingAnn(false);
    }
  };

  const navItems: SidebarNavItem[] = [
    { id: 'events', label: 'My Events', icon: Calendar, count: events.length },
    { id: 'registrations', label: 'Participants & Queue', icon: Users },
    { id: 'scanner', label: 'QR Check-In Desk', icon: QrCode },
    { id: 'analytics', label: 'Live Analytics', icon: BarChart3 },
    { id: 'noshow', label: 'No-Show Forecast', icon: Activity },
    { id: 'impact', label: 'Impact Reports', icon: FileText },
    { id: 'budget', label: 'Budget Tracker', icon: Wallet },
    { id: 'lost_found', label: 'Lost & Found', icon: PackageSearch },
    { id: 'certificates', label: 'Certificates', icon: Award },
    { id: 'announcements', label: 'Announcements', icon: Megaphone, count: announcements.length },
  ];

  const sectionTitles: Record<OrganiserTab, string> = {
    events: 'Event Management',
    registrations: 'Participants & Waitlist',
    scanner: 'Smart QR Check-In Scanner',
    analytics: 'Live Event Analytics',
    noshow: 'No-Show Prediction & Forecast',
    impact: 'Post-Event Impact & Feedback',
    budget: 'Event Budget & Expense Tracker',
    lost_found: 'Lost & Found Moderation',
    certificates: 'Digital Certificates',
    announcements: 'Announcement Centre',
  };

  return (
    <DashboardLayout
      portalLabel="Organiser Studio"
      sectionTitle={sectionTitles[activeTab]}
      navItems={navItems}
      activeTab={activeTab}
      onSelectTab={(id) => setActiveTab(id as OrganiserTab)}
      headerAction={
        <div className="flex items-center gap-3">
          <label className="hidden md:inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none whitespace-nowrap">
            <input
              type="checkbox"
              checked={includeDemo}
              onChange={(e) => setIncludeDemo(e.target.checked)}
              className="accent-indigo-600 rounded"
            />
            <span>Demo Showcase (Read-Only)</span>
          </label>
          <button
            type="button"
            onClick={() => {
              setEditingEvent(null);
              setShowEventModal(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            Create Event
          </button>
        </div>
      }
    >
      {/* TAB 1: EVENT MANAGEMENT */}
      {activeTab === 'events' && (
        <div className="space-y-6">
          {loading ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {[1, 2].map((i) => (
                <div key={i} className="h-64 rounded-xl border border-slate-800 bg-[#0D1322] animate-pulse" />
              ))}
            </div>
          ) : events.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-14 text-center space-y-4">
              <Calendar className="w-9 h-9 text-indigo-400 mx-auto" />
              <div className="space-y-1">
                <h2 className="text-lg font-display font-semibold text-white">Create your first event</h2>
                <p className="text-sm text-slate-400 max-w-md mx-auto">
                  Draft your event details, set capacity and timeline sessions, publish to participants, and scan QR passes live at entry.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingEvent(null);
                  setShowEventModal(true);
                }}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors"
              >
                <Plus className="w-4 h-4" />
                Create Event
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              {events.map((ev) => (
                <article
                  key={ev.id}
                  className="rounded-xl border border-slate-800/80 bg-[#0D1322] overflow-hidden flex flex-col"
                >
                  <div className="flex flex-col sm:flex-row">
                    <div className="sm:w-44 h-40 sm:h-auto shrink-0 bg-[#111827]">
                      <EventImage src={ev.imageUrl} alt={ev.title} className="w-full h-full object-cover" />
                    </div>
                    <div className="p-5 flex-1 min-w-0 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`font-semibold capitalize ${
                              ev.status === 'published'
                                ? 'text-emerald-400'
                                : ev.status === 'draft'
                                  ? 'text-amber-400'
                                  : ev.status === 'completed'
                                    ? 'text-indigo-400'
                                    : 'text-rose-400'
                            }`}
                          >
                            {ev.status}
                          </span>
                          <span className="text-slate-600" aria-hidden="true">·</span>
                          <span className="text-slate-400">{ev.category}</span>
                          <span className="text-slate-600" aria-hidden="true">·</span>
                          <span className="text-slate-400 tabular-nums">{formatEventDate(ev.eventDate)}</span>
                          {ev.isDemo && (
                            <>
                              <span className="text-slate-600" aria-hidden="true">·</span>
                              <span className="text-amber-300/90 font-medium">Demo (Read-Only)</span>
                            </>
                          )}
                        </div>
                        {ev.healthScore && (
                          <span className="font-mono text-xs text-slate-300 tabular-nums">
                            Health {ev.healthScore.score}/100
                          </span>
                        )}
                      </div>

                      <h3 className="text-base font-display font-semibold text-white leading-snug">{ev.title}</h3>
                      <p className="text-xs text-slate-400 truncate">{ev.venue}</p>

                      {/* Real-time numeric counters */}
                      <div className="pt-2 grid grid-cols-3 gap-3 text-xs border-t border-slate-800/60">
                        <div>
                          <p className="text-slate-500">Confirmed</p>
                          <p className="font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                            {ev.confirmedCount}/{ev.capacity}
                          </p>
                        </div>
                        <div>
                          <p className="text-slate-500">Waitlisted</p>
                          <p className="font-mono font-semibold text-amber-400 tabular-nums mt-0.5">{ev.waitlistCount}</p>
                        </div>
                        <div>
                          <p className="text-slate-500">Checked In</p>
                          <p className="font-mono font-semibold text-emerald-400 tabular-nums mt-0.5">
                            {ev.checkedInCount}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Action footer */}
                  <div className="px-5 py-3.5 bg-[#090E1A] border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {!ev.isDemo && ev.status === 'draft' && (
                        <button
                          type="button"
                          onClick={() => void handleStatusChange(ev, 'published')}
                          className="px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-md transition-colors whitespace-nowrap shrink-0"
                        >
                          Publish Event
                        </button>
                      )}
                      {!ev.isDemo && ev.status === 'published' && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedEventId(ev.id);
                            setActiveTab('scanner');
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-md transition-colors whitespace-nowrap shrink-0"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                          Scan QR
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedEventId(ev.id);
                          setActiveTab('registrations');
                        }}
                        className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white border border-slate-800 rounded-md hover:bg-slate-800/60 transition-colors whitespace-nowrap shrink-0"
                      >
                        Attendees
                      </button>
                      {!ev.isDemo && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingEvent(ev);
                            setShowEventModal(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <Link
                        to={`/events/${ev.id}`}
                        className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-indigo-300 transition-colors px-2 py-1"
                        title="View public event page"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        View
                      </Link>
                      {!ev.isDemo && ev.status === 'published' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleStatusChange(ev, 'completed')}
                            className="text-xs text-slate-400 hover:text-indigo-300 px-2 py-1 transition-colors whitespace-nowrap"
                          >
                            Complete
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleStatusChange(ev, 'cancelled')}
                            className="text-xs text-slate-400 hover:text-rose-400 px-2 py-1 transition-colors whitespace-nowrap"
                          >
                            Cancel
                          </button>
                        </>
                      )}
                      {!ev.isDemo && ev.status === 'draft' && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteDraft(ev)}
                          aria-label="Delete draft"
                          className="p-1.5 text-slate-500 hover:text-rose-400 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: REGISTRATIONS & WAITLIST ROSTER */}
      {activeTab === 'registrations' && (
        <div className="space-y-6">
          {events.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center text-sm text-slate-400">
              Create an event first to manage participant registrations.
            </div>
          ) : (
            <>
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="flex flex-col sm:flex-row gap-3 flex-1">
                  <select
                    value={selectedEventId}
                    onChange={(e) => setSelectedEventId(e.target.value)}
                    aria-label="Select event"
                    className="sm:w-72 px-3.5 py-2 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
                  >
                    {events.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        {ev.title}
                      </option>
                    ))}
                  </select>

                  <div className="relative flex-1 max-w-sm">
                    <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={attendeeSearch}
                      onChange={(e) => setAttendeeSearch(e.target.value)}
                      placeholder="Filter by name, email, or pass code..."
                      className="w-full pl-9 pr-3.5 py-2 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </div>

                <div className="flex items-center gap-1 p-1 bg-[#0D1322] border border-slate-800 rounded-lg self-start">
                  {(
                    [
                      ['all', 'All'],
                      ['confirmed', 'Confirmed'],
                      ['waitlisted', 'Waitlist'],
                      ['checked_in', 'Checked In'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setAttendeeStatusFilter(key)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        attendeeStatusFilter === key ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] overflow-hidden">
                {loadingAttendees ? (
                  <div className="p-10 text-center text-sm text-slate-400">Loading registrations...</div>
                ) : filteredAttendees.length === 0 ? (
                  <div className="p-12 text-center space-y-1">
                    <p className="text-sm font-medium text-white">No matching registrations</p>
                    <p className="text-xs text-slate-400">
                      Participants who register for this event will appear here with their pass code and check-in status.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="text-xs text-slate-400 border-b border-slate-800/80 bg-[#090E1A]">
                        <tr>
                          <th className="px-5 py-3 font-medium">Participant</th>
                          <th className="px-4 py-3 font-medium">Pass Code</th>
                          <th className="px-4 py-3 font-medium">Status</th>
                          <th className="px-4 py-3 font-medium">Check-In</th>
                          <th className="px-4 py-3 font-medium">Registered</th>
                          <th className="px-5 py-3 font-medium text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {filteredAttendees.map((reg) => (
                          <tr key={reg.id} className="hover:bg-slate-800/25 transition-colors">
                            <td className="px-5 py-3.5">
                              <p className="font-medium text-white">{reg.participantName}</p>
                              <p className="text-xs text-slate-400">{reg.participantEmail}</p>
                            </td>
                            <td className="px-4 py-3.5 font-mono text-xs text-slate-300 tabular-nums">
                              {reg.registrationCode}
                            </td>
                            <td className="px-4 py-3.5 text-xs">
                              {reg.status === 'confirmed' && (
                                <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Confirmed
                                </span>
                              )}
                              {reg.status === 'waitlisted' && (
                                <span className="inline-flex items-center gap-1.5 text-amber-400 font-medium tabular-nums">
                                  <Clock className="w-3.5 h-3.5" />
                                  Waitlist #{reg.waitlistPosition}
                                </span>
                              )}
                              {reg.status === 'cancelled' && (
                                <span className="inline-flex items-center gap-1.5 text-slate-500">
                                  <XCircle className="w-3.5 h-3.5" />
                                  Cancelled
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3.5 text-xs tabular-nums">
                              {reg.checkedIn ? (
                                <span className="text-emerald-400 font-medium">
                                  Verified · {reg.checkedInAt ? formatEventDateTime(reg.checkedInAt) : ''}
                                </span>
                              ) : (
                                <span className="text-slate-500">Not scanned</span>
                              )}
                            </td>
                            <td className="px-4 py-3.5 text-xs text-slate-400 tabular-nums">
                              {formatEventDate(reg.registeredAt)}
                            </td>
                            <td className="px-5 py-3.5 text-right">
                              {reg.status === 'confirmed' && !reg.checkedIn ? (
                                <button
                                  type="button"
                                  onClick={() => void handleQuickCheckIn(reg)}
                                  className="px-3 py-1.5 text-xs font-medium text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/15 rounded-md transition-colors whitespace-nowrap"
                                >
                                  Check In
                                </button>
                              ) : (
                                <span className="text-xs text-slate-600">—</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 3: QR CHECK-IN SCANNER */}
      {activeTab === 'scanner' && (
        <QrScannerPanel
          events={events}
          selectedEventId={selectedEventId}
          onSelectEvent={setSelectedEventId}
          onCheckInSuccess={() => {
            void loadEventsAndAnnouncements();
            if (selectedEventId) void loadAttendees(selectedEventId);
          }}
        />
      )}

      {/* TAB 4: LIVE ANALYTICS */}
      {activeTab === 'analytics' && <AnalyticsPanel events={events} includeDemo={includeDemo} />}

      {/* TAB 5: NO-SHOW FORECAST */}
      {activeTab === 'noshow' && (
        <NoShowPredictionPanel
          events={events}
          selectedEventId={selectedEventId}
          onSelectEvent={setSelectedEventId}
        />
      )}

      {/* TAB 6: IMPACT REPORTS */}
      {activeTab === 'impact' && (
        <ImpactReportPanel
          events={events}
          selectedEventId={selectedEventId}
          onSelectEvent={setSelectedEventId}
        />
      )}

      {/* TAB 7: BUDGET TRACKER */}
      {activeTab === 'budget' && (
        <BudgetTrackerPanel
          events={events}
          selectedEventId={selectedEventId}
          onSelectEvent={setSelectedEventId}
        />
      )}

      {/* TAB 8: LOST & FOUND MODERATION */}
      {activeTab === 'lost_found' && <LostFoundModerationPanel events={events} includeDemo={includeDemo} />}

      {/* TAB 9: DIGITAL CERTIFICATES */}
      {activeTab === 'certificates' && (
        <CertificatesManagerPanel
          events={events}
          selectedEventId={selectedEventId}
          onSelectEvent={setSelectedEventId}
        />
      )}

      {/* TAB 10: ANNOUNCEMENTS */}
      {activeTab === 'announcements' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <form
            onSubmit={handlePublishAnnouncement}
            className="lg:col-span-5 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 space-y-4"
          >
            <div>
              <h2 className="text-base font-display font-semibold text-white">Broadcast Announcement</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Delivered immediately to all confirmed and waitlisted participants for the selected event.
              </p>
            </div>

            {events.filter((ev) => !ev.isDemo).length === 0 ? (
              <p className="text-sm text-slate-400">
                Create one of your own events first to broadcast live announcements (demo showcase events are read-only).
              </p>
            ) : (
              <>
                <div>
                  <label htmlFor="ann-event" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Target Event
                  </label>
                  <select
                    id="ann-event"
                    value={annEventId}
                    onChange={(e) => setAnnEventId(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
                  >
                    {events
                      .filter((ev) => !ev.isDemo)
                      .map((ev) => (
                        <option key={ev.id} value={ev.id}>
                          {ev.title}
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="ann-priority" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Notice Type
                  </label>
                  <select
                    id="ann-priority"
                    value={annPriority}
                    onChange={(e) => setAnnPriority(e.target.value as AnnouncementPriority)}
                    className="w-full px-3.5 py-2.5 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
                  >
                    <option value="info">General Information</option>
                    <option value="update">Schedule / Venue Update</option>
                    <option value="urgent">Urgent Notice</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="ann-title" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Headline
                  </label>
                  <input
                    id="ann-title"
                    type="text"
                    required
                    minLength={3}
                    maxLength={140}
                    value={annTitle}
                    onChange={(e) => setAnnTitle(e.target.value)}
                    placeholder="Gate B check-in lanes now open"
                    className="w-full px-3.5 py-2.5 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label htmlFor="ann-msg" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Message
                  </label>
                  <textarea
                    id="ann-msg"
                    required
                    minLength={5}
                    maxLength={2000}
                    rows={4}
                    value={annMessage}
                    onChange={(e) => setAnnMessage(e.target.value)}
                    placeholder="Share venue changes, updated timings, or check-in reminders..."
                    className="w-full px-3.5 py-2.5 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 resize-y"
                  />
                </div>

                <button
                  type="submit"
                  disabled={publishingAnn}
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors"
                >
                  <Send className="w-4 h-4" />
                  {publishingAnn ? 'Publishing...' : 'Publish Announcement'}
                </button>
              </>
            )}
          </form>

          <div className="lg:col-span-7 rounded-xl border border-slate-800/80 bg-[#0D1322] overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-800/80">
              <h2 className="text-sm font-display font-semibold text-white">Published History</h2>
            </div>
            {announcements.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-400">No announcements published yet.</div>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {announcements.map((ann) => (
                  <article key={ann.id} className="p-5 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                      <span
                        className={`font-medium ${
                          ann.priority === 'urgent'
                            ? 'text-rose-400'
                            : ann.priority === 'update'
                              ? 'text-amber-400'
                              : 'text-indigo-400'
                        }`}
                      >
                        {ann.priority === 'urgent' ? 'Urgent' : ann.priority === 'update' ? 'Update' : 'Info'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="text-slate-300">{ann.eventTitle}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{formatRelativeTime(ann.createdAt)}</span>
                    </div>
                    <h3 className="text-sm font-semibold text-white">{ann.title}</h3>
                    <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-line">{ann.message}</p>
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {showEventModal && (
        <EventFormModal
          existingEvent={editingEvent}
          onClose={() => {
            setShowEventModal(false);
            setEditingEvent(null);
          }}
          onSaved={async (saved) => {
            setShowEventModal(false);
            setEditingEvent(null);
            await loadEventsAndAnnouncements();
            setSelectedEventId(saved.id);
            notify(
              'success',
              editingEvent ? 'Event updated' : saved.status === 'published' ? 'Event published' : 'Draft saved',
              `"${saved.title}" is saved.`,
            );
          }}
        />
      )}
    </DashboardLayout>
  );
}
