import { useCallback, useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Download, FileText, Star, ThumbsUp } from 'lucide-react';
import { ApiError, apiRequest, formatEventDate } from '../../lib/api';
import { downloadImpactReportPdf } from '../../lib/pdfExport';
import type { EventItem, ImpactReport } from '../../types';

interface ImpactReportPanelProps {
  events: EventItem[];
  selectedEventId: string;
  onSelectEvent: (id: string) => void;
}

export function ImpactReportPanel({
  events,
  selectedEventId,
  onSelectEvent,
}: ImpactReportPanelProps) {
  const [report, setReport] = useState<ImpactReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadReport = useCallback(async (eventId: string) => {
    if (!eventId) {
      setReport(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ report: ImpactReport }>(
        `/api/organiser/events/${eventId}/impact-report`,
      );
      setReport(res.report);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to generate impact report.');
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReport(selectedEventId);
  }, [selectedEventId, loadReport]);

  if (events.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center space-y-2">
        <FileText className="w-8 h-8 text-slate-500 mx-auto" />
        <p className="text-base font-medium text-white">No events to evaluate</p>
        <p className="text-sm text-slate-400">Create an event to inspect attendance, engagement, and participant satisfaction.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-display font-semibold text-white">Post-Event Impact &amp; Satisfaction Report</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Combined attendance, engagement, and participant feedback analytics with downloadable summary PDF.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={selectedEventId}
            onChange={(e) => onSelectEvent(e.target.value)}
            aria-label="Select event for impact report"
            className="sm:w-64 px-3.5 py-2 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
          >
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title}
              </option>
            ))}
          </select>

          {report && (
            <button
              type="button"
              onClick={() => downloadImpactReportPdf(report)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" />
              Download Summary PDF
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-xl border border-slate-800 bg-[#0D1322] animate-pulse" />
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-950/20 p-6 text-sm text-rose-200">{error}</div>
      ) : report ? (
        <>
          {/* Top KPI Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5">
              <p className="text-xs text-slate-400">Attendance Conversion</p>
              <p className="text-2xl font-display font-bold text-emerald-400 tabular-nums mt-1.5">
                {report.attendance.attendanceRate}%
              </p>
              <p className="text-xs text-slate-500 mt-1 tabular-nums">
                {report.attendance.checkedIn} checked in / {report.attendance.confirmed} confirmed
              </p>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5">
              <p className="text-xs text-slate-400">Average Rating</p>
              <p className="text-2xl font-display font-bold text-white tabular-nums mt-1.5 inline-flex items-baseline gap-1.5">
                {report.satisfaction.averageRating.toFixed(1)}
                <span className="text-sm font-normal text-slate-400">/ 5.0</span>
              </p>
              <p className="text-xs text-slate-500 mt-1 tabular-nums">
                {report.engagement.feedbackResponses} response{report.engagement.feedbackResponses === 1 ? '' : 's'} ({report.engagement.feedbackResponseRate}%)
              </p>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5">
              <p className="text-xs text-slate-400">Would Recommend</p>
              <p className="text-2xl font-display font-bold text-indigo-400 tabular-nums mt-1.5">
                {report.satisfaction.recommendationRate}%
              </p>
              <p className="text-xs text-slate-500 mt-1 tabular-nums">
                Content {report.satisfaction.averageContentRating.toFixed(1)} · Ops {report.satisfaction.averageOrganisationRating.toFixed(1)}
              </p>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5">
              <p className="text-xs text-slate-400">Engagement Signals</p>
              <p className="text-2xl font-display font-bold text-white tabular-nums mt-1.5">
                {report.engagement.sessionBookmarks}
              </p>
              <p className="text-xs text-slate-500 mt-1 tabular-nums">
                Agenda saves · {report.engagement.certificatesIssued} certs · {report.engagement.announcementsPublished} notices
              </p>
            </div>
          </div>

          {/* Rating Distribution Chart + Satisfaction Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 space-y-4">
              <div>
                <h3 className="text-sm font-display font-semibold text-white">Rating Distribution (1–5 Stars)</h3>
                <p className="text-xs text-slate-400 mt-0.5">Count of participant ratings submitted for {report.event.title}.</p>
              </div>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={report.satisfaction.ratingDistribution.map((r) => ({
                      label: `${r.stars}★`,
                      count: r.count,
                    }))}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                    <XAxis dataKey="label" stroke="#94A3B8" fontSize={12} tickLine={false} />
                    <YAxis allowDecimals={false} stroke="#94A3B8" fontSize={12} tickLine={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0D1322',
                        borderColor: '#334155',
                        borderRadius: '8px',
                        fontSize: '12px',
                        color: '#F8FAFC',
                      }}
                    />
                    <Bar dataKey="count" name="Responses" fill="#4F46E5" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="lg:col-span-5 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 space-y-5">
              <h3 className="text-sm font-display font-semibold text-white">Dimension Benchmarks</h3>
              <div className="space-y-4 text-xs">
                {[
                  { label: 'Overall Satisfaction', val: report.satisfaction.averageRating, max: 5 },
                  { label: 'Content & Session Quality', val: report.satisfaction.averageContentRating, max: 5 },
                  { label: 'Organisation & Logistics', val: report.satisfaction.averageOrganisationRating, max: 5 },
                  { label: 'Capacity Utilization', val: report.attendance.capacityUtilization, max: 100, isPct: true },
                ].map((metric) => {
                  const pct = Math.min(100, Math.round((metric.val / metric.max) * 100));
                  return (
                    <div key={metric.label} className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-300">{metric.label}</span>
                        <span className="font-mono text-white tabular-nums">
                          {metric.isPct ? `${metric.val}%` : `${metric.val.toFixed(1)} / 5.0`}
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                        <div className="h-full bg-indigo-500 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Attendee Feedback Feed */}
          <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-800/80 flex items-center justify-between">
              <h3 className="text-sm font-display font-semibold text-white">Participant Feedback Responses</h3>
              <span className="text-xs font-mono text-slate-400 tabular-nums">
                {report.feedbackList.length} total
              </span>
            </div>

            {report.feedbackList.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-400">
                No participant feedback submitted yet. Checked-in attendees can rate this event from their dashboard.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {report.feedbackList.map((fb) => (
                  <article key={fb.id} className="p-5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-white">{fb.participantName || 'Participant'}</span>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-amber-400 font-mono tabular-nums">
                          <Star className="w-3.5 h-3.5 fill-amber-400" />
                          {fb.rating}/5
                        </span>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="text-slate-400 tabular-nums">
                          Content {fb.contentRating}/5 · Logistics {fb.organisationRating}/5
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-slate-400">
                        {fb.wouldRecommend && (
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <ThumbsUp className="w-3 h-3" />
                            Recommends
                          </span>
                        )}
                        <span className="tabular-nums">{formatEventDate(fb.createdAt)}</span>
                      </div>
                    </div>
                    {fb.comment && <p className="text-sm text-slate-300 leading-relaxed">{fb.comment}</p>}
                  </article>
                ))}
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
