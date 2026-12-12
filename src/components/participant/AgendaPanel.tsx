import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Bell, Bookmark, Calendar, CalendarPlus, MapPin, Trash2 } from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiRequest, formatEventDate } from '../../lib/api';
import { downloadAgendaIcs } from '../../lib/pdfExport';
import type { AgendaBookmark } from '../../types';

export function AgendaPanel() {
  const { notify } = useToast();
  const [agenda, setAgenda] = useState<AgendaBookmark[]>([]);
  const [loading, setLoading] = useState(true);
  const [browserNotifStatus, setBrowserNotifStatus] = useState<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  );

  const loadAgenda = useCallback(async () => {
    try {
      const res = await apiRequest<{ agenda: AgendaBookmark[] }>('/api/participant/agenda');
      setAgenda(res.agenda);
    } catch (err) {
      notify('error', 'Unable to load personal schedule', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadAgenda();
  }, [loadAgenda]);

  const handleEnableBrowserReminders = async () => {
    if (typeof Notification === 'undefined') {
      notify('info', 'Browser notifications unavailable', 'Use the "Export .ics" reminder button on any session instead.');
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      setBrowserNotifStatus(permission);
      if (permission === 'granted') {
        notify('success', 'Session reminders active', 'You will receive browser alerts before bookmarked sessions begin.');
      } else {
        notify('info', 'Notifications not enabled', 'You can still download .ics calendar reminders for each session.');
      }
    } catch {
      notify('info', 'Calendar fallback ready', 'Download .ics files to add reminders directly to your calendar.');
    }
  };

  const handleReminderChange = async (scheduleId: string, minutes: number) => {
    try {
      await apiRequest(`/api/participant/agenda/bookmarks/${scheduleId}`, {
        method: 'PATCH',
        body: JSON.stringify({ reminderMinutes: minutes }),
      });
      setAgenda((prev) => prev.map((a) => (a.scheduleId === scheduleId ? { ...a, reminderMinutes: minutes } : a)));
      notify('success', 'Reminder updated', minutes === 0 ? 'Reminder disabled for this session.' : `Reminder set to ${minutes} minutes before start.`);
    } catch (err) {
      notify('error', 'Update failed', err instanceof ApiError ? err.message : 'Could not update reminder.');
    }
  };

  const handleRemove = async (scheduleId: string) => {
    try {
      await apiRequest(`/api/participant/agenda/bookmarks/${scheduleId}`, { method: 'DELETE' });
      await loadAgenda();
      notify('info', 'Session removed', 'Removed from your personalised schedule.');
    } catch (err) {
      notify('error', 'Remove failed', err instanceof ApiError ? err.message : 'Could not remove bookmark.');
    }
  };

  const conflictCount = agenda.filter((a) => a.hasConflict).length;

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-display font-semibold text-white">Personalised Event Schedule</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Bookmark sessions from any event page to build a conflict-checked personal agenda with calendar reminders.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleEnableBrowserReminders()}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/15 rounded-lg transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <Bell className="w-3.5 h-3.5" />
          {browserNotifStatus === 'granted' ? 'Browser Reminders Enabled' : 'Enable Browser Reminders'}
        </button>
      </div>

      {conflictCount > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-100 leading-relaxed">
            <p className="font-semibold text-amber-300">
              Schedule Overlap Warning ({conflictCount} conflicting session{conflictCount === 1 ? '' : 's'})
            </p>
            <p className="mt-0.5 text-slate-300">
              One or more bookmarked sessions overlap on the same date. Remove a conflicting bookmark below to resolve your agenda.
            </p>
          </div>
        </div>
      )}

      {loading ? (
        <div className="h-48 rounded-xl border border-slate-800 bg-[#0D1322] animate-pulse" />
      ) : agenda.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center space-y-2">
          <Bookmark className="w-8 h-8 text-slate-500 mx-auto" />
          <p className="text-base font-medium text-white">No bookmarked sessions yet</p>
          <p className="text-sm text-slate-400 max-w-md mx-auto">
            Open any published event and click &ldquo;Bookmark&rdquo; on individual timeline sessions to assemble your personalised agenda.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800/80 bg-[#0D1322]">
          {agenda.map((item) => (
            <div key={item.id} className="p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-2 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span className="font-mono text-indigo-300 tabular-nums">
                    {formatEventDate(item.eventDate)} · {item.startTime}–{item.endTime}
                  </span>
                  <span aria-hidden="true">·</span>
                  <Link to={`/events/${item.eventId}`} className="text-slate-300 hover:text-white transition-colors">
                    {item.eventTitle}
                  </Link>
                  {item.hasConflict && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 text-amber-400 font-medium">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Overlaps: {item.conflictingSessionTitles.join(', ')}
                      </span>
                    </>
                  )}
                </div>

                <h3 className="text-base font-display font-semibold text-white">{item.sessionTitle}</h3>
                {item.sessionDescription && <p className="text-xs text-slate-400">{item.sessionDescription}</p>}

                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-slate-500" />
                    {item.location} · {item.eventVenue}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-slate-500" />
                    Reminder: {item.reminderMinutes === 0 ? 'Off' : `${item.reminderMinutes}m prior`}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <select
                  aria-label={`Reminder lead time for ${item.sessionTitle}`}
                  value={item.reminderMinutes}
                  onChange={(e) => void handleReminderChange(item.scheduleId, Number(e.target.value))}
                  className="px-2.5 py-1.5 text-xs bg-[#070B14] border border-slate-800 rounded-lg text-slate-200 focus:outline-none focus:border-indigo-500"
                >
                  <option value={0}>No reminder</option>
                  <option value={5}>5 min before</option>
                  <option value={15}>15 min before</option>
                  <option value={30}>30 min before</option>
                  <option value={60}>60 min before</option>
                </select>

                <button
                  type="button"
                  onClick={() => downloadAgendaIcs(item)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white border border-slate-800 hover:bg-slate-800/60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <CalendarPlus className="w-3.5 h-3.5" />
                  Export .ics
                </button>

                <button
                  type="button"
                  onClick={() => void handleRemove(item.scheduleId)}
                  aria-label="Remove bookmark"
                  className="p-2 text-slate-500 hover:text-rose-400 rounded-lg hover:bg-slate-800/50 transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
