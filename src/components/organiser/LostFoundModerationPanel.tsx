import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Lock, PackageSearch } from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiRequest, formatRelativeTime } from '../../lib/api';
import type { EventItem, LostFoundItem, LostFoundStatus } from '../../types';

interface LostFoundModerationPanelProps {
  events: EventItem[];
  includeDemo?: boolean;
}

export function LostFoundModerationPanel({ events, includeDemo = false }: LostFoundModerationPanelProps) {
  const { notify } = useToast();
  const [items, setItems] = useState<LostFoundItem[]>([]);
  const [filterEventId, setFilterEventId] = useState('all');
  const [loading, setLoading] = useState(true);
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadItems = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: LostFoundItem[] }>(
        `/api/organiser/lost-found?eventId=${encodeURIComponent(filterEventId)}${includeDemo ? '&includeDemo=true' : ''}`,
      );
      setItems(res.items);
      setNotesById((prev) => {
        const next = { ...prev };
        for (const it of res.items) {
          if (next[it.id] === undefined) next[it.id] = it.moderationNote || '';
        }
        return next;
      });
    } catch (err) {
      notify('error', 'Failed to load moderation queue', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setLoading(false);
    }
  }, [filterEventId, includeDemo, notify]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  const handleModerate = async (item: LostFoundItem, nextStatus: LostFoundStatus) => {
    setBusyId(item.id);
    try {
      await apiRequest(`/api/organiser/lost-found/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextStatus,
          moderationNote: notesById[item.id] ?? '',
        }),
      });
      await loadItems();
      notify('success', `Report marked as ${nextStatus}`, `"${item.itemName}" status updated and reporter notified.`);
    } catch (err) {
      notify('error', 'Moderation failed', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-display font-semibold text-white">Lost &amp; Found Moderation Desk</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Review submitted reports, coordinate handoffs using private organiser-only contact notes, and mark items returned.
          </p>
        </div>

        <select
          value={filterEventId}
          onChange={(e) => setFilterEventId(e.target.value)}
          aria-label="Filter Lost & Found by event"
          className="sm:w-64 px-3.5 py-2 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
        >
          <option value="all">All My Events</option>
          {events.map((ev) => (
            <option key={ev.id} value={ev.id}>
              {ev.title}
            </option>
          ))}
        </select>
      </div>

      {loading ? (
        <div className="h-48 rounded-xl border border-slate-800 bg-[#0D1322] animate-pulse" />
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center space-y-2">
          <PackageSearch className="w-8 h-8 text-slate-500 mx-auto" />
          <p className="text-base font-medium text-white">No lost or found reports</p>
          <p className="text-sm text-slate-400">
            Items reported by participants for your events will appear here for moderation.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800/80 bg-[#0D1322]">
          {items.map((item) => (
            <div key={item.id} className="p-6 space-y-4">
              <div className="flex flex-col md:flex-row gap-5">
                {item.photoUrl && (
                  <img
                    src={item.photoUrl}
                    alt={item.itemName}
                    referrerPolicy="no-referrer"
                    className="w-full md:w-36 h-32 object-cover rounded-lg border border-slate-800 shrink-0"
                  />
                )}

                <div className="flex-1 min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className={item.reportType === 'lost' ? 'text-amber-400 font-semibold' : 'text-emerald-400 font-semibold'}>
                      {item.reportType === 'lost' ? 'Lost Item' : 'Found Item'}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span
                      className={`font-medium capitalize ${
                        item.status === 'returned'
                          ? 'text-emerald-400'
                          : item.status === 'approved' || item.status === 'matched'
                            ? 'text-indigo-400'
                            : item.status === 'rejected'
                              ? 'text-rose-400'
                              : 'text-amber-400'
                      }`}
                    >
                      {item.status}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-slate-300">{item.eventTitle}</span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-slate-400 tabular-nums">{formatRelativeTime(item.createdAt)}</span>
                  </div>

                  <h3 className="text-base font-semibold text-white">{item.itemName}</h3>
                  <p className="text-sm text-slate-300 leading-relaxed">{item.description}</p>

                  <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400 pt-1">
                    <span>Reported by {item.reporterName}</span>
                    {item.locationHint && <span>Location: {item.locationHint}</span>}
                  </div>

                  {item.contactNote && (
                    <div className="mt-2 rounded-lg border border-indigo-500/30 bg-indigo-950/20 px-3.5 py-2.5 flex items-start gap-2 text-xs">
                      <Lock className="w-3.5 h-3.5 text-indigo-400 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-semibold text-indigo-300">Private Reporter Contact (Organiser-Only): </span>
                        <span className="text-slate-200">{item.contactNote}</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-800/70 flex flex-col lg:flex-row lg:items-center gap-3">
                <input
                  type="text"
                  maxLength={300}
                  value={notesById[item.id] ?? ''}
                  onChange={(e) => setNotesById((prev) => ({ ...prev, [item.id]: e.target.value }))}
                  placeholder="Optional desk handoff note (e.g., Ready for pickup at Registration Desk B)..."
                  className="flex-1 px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                />

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {item.status !== 'approved' && item.status !== 'returned' && (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleModerate(item, 'approved')}
                      className="px-3 py-1.5 text-xs font-medium text-indigo-200 border border-indigo-500/40 hover:bg-indigo-500/15 rounded-md transition-colors whitespace-nowrap"
                    >
                      Approve Publicly
                    </button>
                  )}
                  {item.status !== 'matched' && item.status !== 'returned' && (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleModerate(item, 'matched')}
                      className="px-3 py-1.5 text-xs font-medium text-slate-200 border border-slate-700 hover:bg-slate-800/60 rounded-md transition-colors whitespace-nowrap"
                    >
                      Mark Matched
                    </button>
                  )}
                  {item.status !== 'returned' && (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleModerate(item, 'returned')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 rounded-md transition-colors whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Mark Returned
                    </button>
                  )}
                  {item.status !== 'rejected' && item.status !== 'returned' && (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleModerate(item, 'rejected')}
                      className="px-3 py-1.5 text-xs font-medium text-slate-400 hover:text-rose-300 border border-slate-800 hover:border-rose-500/40 rounded-md transition-colors whitespace-nowrap"
                    >
                      Reject
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
