import React, { useCallback, useEffect, useState } from 'react';
import { MessageSquare, Star } from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiRequest, formatEventDate } from '../../lib/api';
import type { EventFeedbackItem, RegistrationItem } from '../../types';

interface FeedbackPanelProps {
  registrations: RegistrationItem[];
}

export function FeedbackPanel({ registrations }: FeedbackPanelProps) {
  const { notify } = useToast();
  const [submitted, setSubmitted] = useState<EventFeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);

  const eligibleRegistrations = registrations.filter(
    (r) =>
      r.status === 'confirmed' &&
      (r.checkedIn || r.event?.status === 'completed' || (r.event && new Date(r.event.eventDate).getTime() <= Date.now())),
  );

  const [selectedEventId, setSelectedEventId] = useState(eligibleRegistrations[0]?.eventId || '');
  const [rating, setRating] = useState(5);
  const [contentRating, setContentRating] = useState(5);
  const [organisationRating, setOrganisationRating] = useState(5);
  const [wouldRecommend, setWouldRecommend] = useState(true);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadFeedback = useCallback(async () => {
    try {
      const res = await apiRequest<{ feedback: EventFeedbackItem[] }>('/api/participant/feedback');
      setSubmitted(res.feedback);
    } catch {
      // Ignore quietly
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFeedback();
  }, [loadFeedback]);

  useEffect(() => {
    if (!selectedEventId && eligibleRegistrations[0]) {
      setSelectedEventId(eligibleRegistrations[0].eventId);
    }
  }, [eligibleRegistrations, selectedEventId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId) return;
    setSubmitting(true);
    try {
      await apiRequest(`/api/events/${selectedEventId}/feedback`, {
        method: 'POST',
        body: JSON.stringify({ rating, contentRating, organisationRating, wouldRecommend, comment }),
      });
      setComment('');
      await loadFeedback();
      notify('success', 'Feedback submitted', 'Thank you for sharing your post-event review.');
    } catch (err) {
      notify('error', 'Could not submit feedback', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const renderRatingRow = (label: string, value: number, onChange: (n: number) => void) => (
    <div className="flex items-center justify-between gap-4">
      <span className="text-xs font-medium text-slate-300">{label}</span>
      <div className="flex items-center gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => onChange(n)}
            aria-label={`${label} ${n} out of 5`}
            className="p-1 text-slate-500 hover:text-amber-400 transition-colors"
          >
            <Star className={`w-4 h-4 ${n <= value ? 'fill-amber-400 text-amber-400' : ''}`} />
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <form
        onSubmit={handleSubmit}
        className="lg:col-span-5 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 space-y-4"
      >
        <div>
          <h2 className="text-base font-display font-semibold text-white">Submit Post-Event Feedback</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Available once your QR pass is checked in or an attended event concludes.
          </p>
        </div>

        {eligibleRegistrations.length === 0 ? (
          <div className="rounded-lg border border-slate-800 bg-[#070B14] p-4 text-xs text-slate-400 leading-relaxed">
            No eligible events yet. Once you check in at a confirmed event, you can rate sessions, organisation, and share feedback here.
          </div>
        ) : (
          <>
            <div>
              <label htmlFor="fb-event" className="block text-xs font-medium text-slate-300 mb-1.5">
                Attended Event
              </label>
              <select
                id="fb-event"
                value={selectedEventId}
                onChange={(e) => setSelectedEventId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
              >
                {eligibleRegistrations.map((r) => (
                  <option key={r.eventId} value={r.eventId}>
                    {r.event?.title || r.eventId}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-3 pt-2 border-t border-slate-800/70">
              {renderRatingRow('Overall Experience', rating, setRating)}
              {renderRatingRow('Session Content Quality', contentRating, setContentRating)}
              {renderRatingRow('Organisation & Check-In', organisationRating, setOrganisationRating)}
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={wouldRecommend}
                onChange={(e) => setWouldRecommend(e.target.checked)}
                className="accent-indigo-600"
              />
              I would recommend future events from this organiser
            </label>

            <div>
              <label htmlFor="fb-comment" className="block text-xs font-medium text-slate-300 mb-1.5">
                Comments &amp; Highlights
              </label>
              <textarea
                id="fb-comment"
                rows={4}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="What worked well and what could be improved?"
                className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 resize-y"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors"
            >
              {submitting ? 'Submitting...' : 'Save Feedback'}
            </button>
          </>
        )}
      </form>

      <div className="lg:col-span-7 rounded-xl border border-slate-800/80 bg-[#0D1322] overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800/80">
          <h3 className="text-sm font-display font-semibold text-white">Your Submitted Reviews</h3>
        </div>
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-400">Loading feedback...</div>
        ) : submitted.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <MessageSquare className="w-7 h-7 text-slate-500 mx-auto" />
            <p className="text-sm text-slate-400">You have not submitted any event feedback yet.</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-800/70">
            {submitted.map((fb) => (
              <div key={fb.id} className="p-5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-white">{fb.eventTitle}</span>
                  <span className="font-mono text-amber-400 tabular-nums">{fb.rating}/5 stars</span>
                </div>
                <p className="text-xs text-slate-400 tabular-nums">
                  Content {fb.contentRating}/5 · Organisation {fb.organisationRating}/5 ·{' '}
                  {fb.wouldRecommend ? 'Recommended' : 'Not recommended'} · {formatEventDate(fb.createdAt)}
                </p>
                {fb.comment && <p className="text-sm text-slate-300 leading-relaxed">{fb.comment}</p>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
