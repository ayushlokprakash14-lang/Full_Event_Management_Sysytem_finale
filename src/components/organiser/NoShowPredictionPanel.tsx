import { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Info, Minus, TrendingUp } from 'lucide-react';
import { ApiError, apiRequest } from '../../lib/api';
import type { EventItem, NoShowPrediction } from '../../types';

interface NoShowPredictionPanelProps {
  events: EventItem[];
  selectedEventId: string;
  onSelectEvent: (id: string) => void;
}

export function NoShowPredictionPanel({
  events,
  selectedEventId,
  onSelectEvent,
}: NoShowPredictionPanelProps) {
  const [prediction, setPrediction] = useState<NoShowPrediction | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPrediction = useCallback(async (eventId: string) => {
    if (!eventId) {
      setPrediction(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ prediction: NoShowPrediction }>(
        `/api/organiser/events/${eventId}/noshow-prediction`,
      );
      setPrediction(res.prediction);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load attendance forecast.');
      setPrediction(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPrediction(selectedEventId);
  }, [selectedEventId, loadPrediction]);

  if (events.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center space-y-2">
        <Activity className="w-8 h-8 text-slate-500 mx-auto" />
        <p className="text-base font-medium text-white">No events available for forecasting</p>
        <p className="text-sm text-slate-400">Create and publish an event to estimate expected attendance and no-show risk.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Event selector bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-display font-semibold text-white">Attendance &amp; No-Show Forecast</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Transparent estimation combining your historical check-in data and live registration signals.
          </p>
        </div>

        <select
          value={selectedEventId}
          onChange={(e) => onSelectEvent(e.target.value)}
          aria-label="Select event for no-show prediction"
          className="sm:w-72 px-3.5 py-2 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
        >
          {events.map((ev) => (
            <option key={ev.id} value={ev.id}>
              {ev.title}
            </option>
          ))}
        </select>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-xl border border-slate-800 bg-[#0D1322] animate-pulse" />
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-950/20 p-6 text-sm text-rose-200">{error}</div>
      ) : prediction ? (
        <>
          {/* KPI Summary Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5">
              <p className="text-xs text-slate-400">Estimated Attendance Rate</p>
              <p className="text-2xl font-display font-bold text-emerald-400 tabular-nums mt-1.5">
                {prediction.estimatedAttendanceRate}%
              </p>
              <p className="text-xs text-slate-500 mt-1 tabular-nums">
                Est. no-show rate: {prediction.estimatedNoShowRate}%
              </p>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5">
              <p className="text-xs text-slate-400">Projected Attendees</p>
              <p className="text-2xl font-display font-bold text-white tabular-nums mt-1.5">
                {prediction.predictedAttendees}
                <span className="text-sm font-normal text-slate-400"> / {prediction.confirmedRegistrations}</span>
              </p>
              <p className="text-xs text-slate-500 mt-1 tabular-nums">
                Currently checked in: {prediction.checkedInCount}
              </p>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5">
              <p className="text-xs text-slate-400">Projected No-Shows</p>
              <p className="text-2xl font-display font-bold text-amber-400 tabular-nums mt-1.5">
                {prediction.predictedNoShows}
              </p>
              <p className="text-xs text-slate-500 mt-1">Confirmed seats likely unoccupied</p>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5">
              <p className="text-xs text-slate-400">Prediction Confidence</p>
              <p
                className={`text-2xl font-display font-bold mt-1.5 ${
                  prediction.confidence === 'High'
                    ? 'text-emerald-400'
                    : prediction.confidence === 'Medium'
                      ? 'text-indigo-400'
                      : 'text-amber-400'
                }`}
              >
                {prediction.confidence}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {prediction.dataMode === 'historical_hybrid'
                  ? `Historical + signals (${prediction.historicalEventsUsed} past event${prediction.historicalEventsUsed === 1 ? '' : 's'})`
                  : 'Transparent rule-based baseline'}
              </p>
            </div>
          </div>

          {/* Explanation Factors */}
          <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-display font-semibold text-white">Contributing Factors &amp; Methodology</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Each factor adjusts the estimated attendance probability from live database records.
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs font-mono text-indigo-300">
                <TrendingUp className="w-3.5 h-3.5" />
                {prediction.dataMode === 'historical_hybrid' ? 'Historical Hybrid Model' : 'Rule-Based Fallback'}
              </span>
            </div>

            <div className="divide-y divide-slate-800/70">
              {prediction.factors.map((factor, idx) => (
                <div key={idx} className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    {factor.impact === 'positive' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    ) : factor.impact === 'risk' ? (
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    ) : (
                      <Minus className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                    )}
                    <div>
                      <p className="text-sm font-medium text-white">{factor.label}</p>
                      <p className="text-xs text-slate-400 mt-1 leading-relaxed">{factor.explanation}</p>
                    </div>
                  </div>
                  <span
                    className={`text-xs font-mono tabular-nums whitespace-nowrap shrink-0 self-start ${
                      factor.impact === 'positive'
                        ? 'text-emerald-400'
                        : factor.impact === 'risk'
                          ? 'text-amber-400'
                          : 'text-slate-300'
                    }`}
                  >
                    {factor.value}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Transparent Non-Guarantee Disclaimer */}
          <div className="rounded-xl border border-slate-800/80 bg-[#0A101D] p-5 flex items-start gap-3">
            <Info className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="text-xs font-semibold text-slate-200">Estimate Disclaimer — Not a Guaranteed Outcome</p>
              <p className="text-xs text-slate-400 leading-relaxed">{prediction.disclaimer}</p>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
