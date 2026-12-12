import { useCallback, useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, BarChart3, RefreshCw } from 'lucide-react';
import { ApiError, apiRequest } from '../../lib/api';
import type { EventAnalytics, EventItem, HealthScoreBreakdown, PlatformAnalytics } from '../../types';

interface AnalyticsPanelProps {
  events: EventItem[];
  initialEventId?: string;
  includeDemo?: boolean;
}

function HealthScoreCard({ title, health }: { title: string; health: HealthScoreBreakdown }) {
  const tone =
    health.score >= 80
      ? 'text-emerald-400'
      : health.score >= 60
        ? 'text-indigo-400'
        : health.score >= 35
          ? 'text-amber-400'
          : 'text-rose-400';

  return (
    <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-400">
            Event Health Score · {health.mode === 'upcoming' ? 'Upcoming Pre-Event Model' : 'Live / Completed Attendance Model'}
          </p>
          <h3 className="text-base font-display font-semibold text-white mt-1">{title}</h3>
        </div>
        <div className="text-right shrink-0">
          <p className={`text-3xl font-display font-bold tabular-nums ${tone}`}>{health.score}/100</p>
          <p className={`text-xs font-medium mt-0.5 ${tone}`}>{health.category}</p>
        </div>
      </div>

      <div className="space-y-3 pt-4 border-t border-slate-800/80">
        {health.metrics.map((m) => (
          <div key={m.label} className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-300 font-medium">
                {m.label} <span className="text-slate-500">({m.weight}% weight)</span>
              </span>
              <span className="font-mono text-slate-200 tabular-nums">
                {m.value}% · <span className="text-slate-400 font-sans">{m.detail}</span>
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
              <div className="h-full bg-indigo-500 transition-all" style={{ width: `${m.value}%` }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AnalyticsPanel({ events, initialEventId = 'all', includeDemo = false }: AnalyticsPanelProps) {
  const [scope, setScope] = useState<string>(initialEventId);
  const [platformData, setPlatformData] = useState<PlatformAnalytics | null>(null);
  const [eventData, setEventData] = useState<EventAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = useCallback(async () => {
    try {
      setError(null);
      if (scope === 'all') {
        const res = await apiRequest<{ analytics: PlatformAnalytics }>(
          `/api/organiser/analytics${includeDemo ? '?includeDemo=true' : ''}`,
        );
        setPlatformData(res.analytics);
        setEventData(null);
      } else {
        const res = await apiRequest<{ analytics: EventAnalytics }>(`/api/organiser/events/${scope}/analytics`);
        setEventData(res.analytics);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load analytics.');
    } finally {
      setLoading(false);
    }
  }, [scope, includeDemo]);

  useEffect(() => {
    setLoading(true);
    void loadAnalytics();
  }, [loadAnalytics]);

  // Connect to Server-Sent Events stream for live analytics updates + 15s fallback poll
  useEffect(() => {
    let es: EventSource | null = null;
    try {
      es = new EventSource('/api/organiser/stream', { withCredentials: true });
      es.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(evt.data) as { type?: string };
          if (parsed.type && parsed.type !== 'connected') {
            void loadAnalytics();
          }
        } catch {
          // Ignore malformed keepalive
        }
      };
    } catch {
      // Fallback polling below handles environments without SSE
    }

    const interval = setInterval(() => {
      void loadAnalytics();
    }, 15000);

    return () => {
      es?.close();
      clearInterval(interval);
    };
  }, [loadAnalytics]);

  if (events.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center space-y-2">
        <BarChart3 className="w-8 h-8 text-slate-500 mx-auto" />
        <p className="text-base font-medium text-white">No event analytics yet</p>
        <p className="text-sm text-slate-400">Create and publish an event to monitor registrations and attendance live.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Scope selector */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1 max-w-md">
          <label htmlFor="analytics-scope" className="text-xs font-medium text-slate-400 whitespace-nowrap">
            View Scope
          </label>
          <select
            id="analytics-scope"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            className="flex-1 px-3.5 py-2 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
          >
            <option value="all">All My Events (Platform Overview)</option>
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={() => void loadAnalytics()}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white border border-slate-800 rounded-lg hover:bg-slate-800/50 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Metrics
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-sm text-rose-200">{error}</div>
      )}

      {/* ALL EVENTS OVERVIEW */}
      {scope === 'all' && platformData && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
            {[
              { label: 'Total Events', value: platformData.totals.totalEvents, sub: `${platformData.totals.publishedEvents} published` },
              { label: 'Total Sign-Ups', value: platformData.totals.totalRegistrations, sub: `${platformData.totals.waitlistedRegistrations} waitlisted` },
              { label: 'Confirmed', value: platformData.totals.confirmedRegistrations, sub: `of ${platformData.totals.totalCapacity} capacity` },
              { label: 'Available Seats', value: platformData.totals.availableSeats, sub: 'across active events' },
              { label: 'Checked In', value: platformData.totals.checkedInParticipants, sub: 'verified QR scans' },
              { label: 'Attendance Rate', value: `${platformData.totals.attendancePercentage}%`, sub: 'checked-in / confirmed' },
            ].map((kpi) => (
              <div key={kpi.label} className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-4">
                <p className="text-xs text-slate-400">{kpi.label}</p>
                <p className="text-2xl font-display font-bold text-white tabular-nums mt-1.5">{kpi.value}</p>
                <p className="text-[11px] text-slate-500 mt-1 tabular-nums">{kpi.sub}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6">
              <div className="mb-5">
                <h3 className="text-base font-display font-semibold text-white">Registration Trend</h3>
                <p className="text-xs text-slate-400 mt-0.5">Daily confirmed and waitlisted sign-ups from database records.</p>
              </div>
              {platformData.registrationTrends.length === 0 ? (
                <div className="h-64 flex items-center justify-center text-sm text-slate-500">
                  No registrations recorded yet.
                </div>
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={platformData.registrationTrends} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                      <defs>
                        <linearGradient id="confirmedGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#6366F1" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="#6366F1" stopOpacity={0.0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                      <XAxis dataKey="date" stroke="#64748B" fontSize={11} tickLine={false} axisLine={false} />
                      <YAxis allowDecimals={false} stroke="#64748B" fontSize={11} tickLine={false} axisLine={false} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0F172A',
                          borderColor: '#1E293B',
                          borderRadius: '8px',
                          fontSize: '12px',
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="confirmed"
                        name="Confirmed"
                        stroke="#6366F1"
                        strokeWidth={2}
                        fill="url(#confirmedGrad)"
                      />
                      <Area
                        type="monotone"
                        dataKey="waitlisted"
                        name="Waitlisted"
                        stroke="#F59E0B"
                        strokeWidth={2}
                        fill="transparent"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="lg:col-span-6 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6">
              <div className="mb-5">
                <h3 className="text-base font-display font-semibold text-white">Event Capacity vs Attendance</h3>
                <p className="text-xs text-slate-400 mt-0.5">Confirmed registrations and verified check-ins per event.</p>
              </div>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={platformData.eventComparison.map((e) => ({
                      ...e,
                      shortTitle: e.title.length > 18 ? `${e.title.slice(0, 18)}…` : e.title,
                    }))}
                    margin={{ top: 8, right: 12, left: -16, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                    <XAxis dataKey="shortTitle" stroke="#64748B" fontSize={11} tickLine={false} axisLine={false} />
                    <YAxis allowDecimals={false} stroke="#64748B" fontSize={11} tickLine={false} axisLine={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0F172A',
                        borderColor: '#1E293B',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                    />
                    <Bar dataKey="capacity" name="Capacity" fill="#1E293B" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="confirmed" name="Confirmed" fill="#6366F1" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="checkedIn" name="Checked In" fill="#10B981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Per-event Health Score Summary Table */}
          <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-800/80 flex items-center justify-between">
              <h3 className="text-sm font-display font-semibold text-white flex items-center gap-2">
                <Activity className="w-4 h-4 text-indigo-400" />
                Event Performance &amp; Health Scores
              </h3>
              <span className="text-xs text-slate-400">Select any event to inspect breakdown</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-slate-400 border-b border-slate-800/80 bg-[#090E1A]">
                  <tr>
                    <th className="px-6 py-3 font-medium">Event</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">Confirmed</th>
                    <th className="px-4 py-3 font-medium text-right">Waitlist</th>
                    <th className="px-4 py-3 font-medium text-right">Checked In</th>
                    <th className="px-4 py-3 font-medium text-right">Attendance</th>
                    <th className="px-6 py-3 font-medium text-right">Health Score</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {platformData.eventComparison.map((row) => (
                    <tr
                      key={row.eventId}
                      onClick={() => setScope(row.eventId)}
                      className="hover:bg-slate-800/30 cursor-pointer transition-colors"
                    >
                      <td className="px-6 py-3.5 font-medium text-white">{row.title}</td>
                      <td className="px-4 py-3.5 text-xs text-slate-400 capitalize">{row.status}</td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-200">
                        {row.confirmed}/{row.capacity}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-amber-400">{row.waitlisted}</td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-emerald-400">{row.checkedIn}</td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-200">
                        {row.attendanceRate}%
                      </td>
                      <td className="px-6 py-3.5 text-right font-mono tabular-nums">
                        <span className="text-white font-semibold">{row.healthScore.score}/100</span>
                        <span className="text-xs text-slate-400 font-sans ml-2">{row.healthScore.category}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* EVENT-SPECIFIC ANALYTICS DRILLDOWN */}
      {scope !== 'all' && eventData && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
            {[
              { label: 'Capacity', value: eventData.totals.capacity },
              { label: 'Confirmed', value: eventData.totals.confirmed },
              { label: 'Available Seats', value: eventData.totals.availableSeats },
              { label: 'Waitlisted', value: eventData.totals.waitlisted },
              { label: 'Checked In', value: eventData.totals.checkedIn },
              { label: 'Attendance %', value: `${eventData.totals.attendancePercentage}%` },
            ].map((kpi) => (
              <div key={kpi.label} className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-4">
                <p className="text-xs text-slate-400">{kpi.label}</p>
                <p className="text-2xl font-display font-bold text-white tabular-nums mt-1.5">{kpi.value}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6">
              <HealthScoreCard title={eventData.event.title} health={eventData.healthScore} />
            </div>

            <div className="lg:col-span-6 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6">
              <div className="mb-4">
                <h3 className="text-base font-display font-semibold text-white">Event Registration Trend</h3>
                <p className="text-xs text-slate-400 mt-0.5">Confirmed and waitlisted entries for this event over time.</p>
              </div>
              {eventData.registrationTrends.length === 0 ? (
                <div className="h-56 flex items-center justify-center text-sm text-slate-500">
                  No registrations for this event yet.
                </div>
              ) : (
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={eventData.registrationTrends} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                      <XAxis dataKey="date" stroke="#64748B" fontSize={11} tickLine={false} axisLine={false} />
                      <YAxis allowDecimals={false} stroke="#64748B" fontSize={11} tickLine={false} axisLine={false} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0F172A',
                          borderColor: '#1E293B',
                          borderRadius: '8px',
                          fontSize: '12px',
                        }}
                      />
                      <Area type="monotone" dataKey="confirmed" name="Confirmed" stroke="#6366F1" fill="#6366F1" fillOpacity={0.2} />
                      <Area type="monotone" dataKey="waitlisted" name="Waitlisted" stroke="#F59E0B" fill="transparent" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
