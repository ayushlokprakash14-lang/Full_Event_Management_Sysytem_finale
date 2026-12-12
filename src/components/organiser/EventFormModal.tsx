import React, { useState } from 'react';
import { AlertCircle, Plus, Trash2, X } from 'lucide-react';
import { ApiError, apiRequest, EVENT_CATEGORIES, PRESET_EVENT_IMAGES } from '../../lib/api';
import type { EventItem, EventMode, EventStatus, ScheduleItem } from '../../types';

interface EventFormModalProps {
  existingEvent?: EventItem | null;
  onSaved: (event: EventItem) => void;
  onClose: () => void;
}

function toLocalDateTimeInput(iso: string | null | undefined, offsetDays = 14): string {
  const date = iso ? new Date(iso) : new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function EventFormModal({ existingEvent, onSaved, onClose }: EventFormModalProps) {
  const isEditing = Boolean(existingEvent);

  const [title, setTitle] = useState(existingEvent?.title || '');
  const [description, setDescription] = useState(existingEvent?.description || '');
  const [category, setCategory] = useState(existingEvent?.category || 'Technology');
  const [eventMode, setEventMode] = useState<EventMode>(existingEvent?.eventMode || 'offline');
  const [entryFee, setEntryFee] = useState(String(existingEvent?.entryFee ?? 0));
  const [tagsInput, setTagsInput] = useState((existingEvent?.tags || []).join(', '));
  const [venue, setVenue] = useState(existingEvent?.venue || '');
  const [eventDate, setEventDate] = useState(toLocalDateTimeInput(existingEvent?.eventDate, 14));
  const [endDate, setEndDate] = useState(existingEvent?.endDate ? toLocalDateTimeInput(existingEvent.endDate, 14) : '');
  const [registrationDeadline, setRegistrationDeadline] = useState(
    toLocalDateTimeInput(existingEvent?.registrationDeadline, 12),
  );
  const [capacity, setCapacity] = useState(String(existingEvent?.capacity ?? 100));
  const [status, setStatus] = useState<EventStatus>(existingEvent?.status || 'draft');
  const [imageUrl, setImageUrl] = useState(existingEvent?.imageUrl || PRESET_EVENT_IMAGES[0].url);
  const [schedule, setSchedule] = useState<ScheduleItem[]>(
    existingEvent?.schedule && existingEvent.schedule.length > 0
      ? existingEvent.schedule
      : [
          { title: 'Doors Open & QR Check-In', description: 'Scan your digital QR pass at entry.', startTime: '09:00', endTime: '09:30', location: 'Main Lobby' },
          { title: 'Opening Keynote', description: 'Main stage welcome and session overview.', startTime: '09:30', endTime: '10:30', location: 'Main Stage' },
        ],
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const addScheduleRow = () => {
    setSchedule((prev) => [...prev, { title: '', description: '', startTime: '11:00', endTime: '12:00', location: '' }]);
  };

  const updateScheduleRow = (index: number, field: keyof ScheduleItem, value: string) => {
    setSchedule((prev) => prev.map((item, i) => (i === index ? { ...item, [field]: value } : item)));
  };

  const removeScheduleRow = (index: number) => {
    setSchedule((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = async (e: React.FormEvent, overrideStatus?: EventStatus) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const payload = {
        title,
        description,
        category,
        eventMode,
        entryFee: Number(entryFee) || 0,
        currency: existingEvent?.currency || 'INR',
        tags: tagsInput
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        venue,
        eventDate: new Date(eventDate).toISOString(),
        endDate: endDate ? new Date(endDate).toISOString() : null,
        registrationDeadline: new Date(registrationDeadline).toISOString(),
        capacity: Number(capacity),
        status: overrideStatus || status,
        imageUrl,
        schedule: schedule.filter((s) => s.title.trim() && s.startTime.trim() && s.endTime.trim()),
      };

      const res = isEditing
        ? await apiRequest<{ event: EventItem }>(`/api/organiser/events/${existingEvent!.id}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          })
        : await apiRequest<{ event: EventItem }>('/api/organiser/events', {
            method: 'POST',
            body: JSON.stringify(payload),
          });

      onSaved(res.event);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save event. Please verify all fields.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={isEditing ? 'Edit Event' : 'Create Event'}
    >
      <div className="w-full max-w-3xl my-8 rounded-2xl border border-slate-800 bg-[#0D1322] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800/80">
          <div>
            <h2 className="text-lg font-display font-semibold text-white">
              {isEditing ? 'Edit Event' : 'Create New Event'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Configure event capacity, registration deadline, cover media, and chronological schedule.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800/60"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={(e) => handleSubmit(e)} className="p-6 space-y-6 max-h-[78vh] overflow-y-auto">
          {error && (
            <div className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-sm text-rose-200">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label htmlFor="ev-title" className="block text-xs font-medium text-slate-300 mb-1.5">
                Event Title
              </label>
              <input
                id="ev-title"
                type="text"
                required
                minLength={3}
                maxLength={140}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Cloud Infrastructure & Security Summit 2027"
                className="w-full px-3.5 py-2.5 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div className="md:col-span-2">
              <label htmlFor="ev-desc" className="block text-xs font-medium text-slate-300 mb-1.5">
                Description
              </label>
              <textarea
                id="ev-desc"
                required
                minLength={10}
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe what participants will experience, key speakers, and check-in instructions."
                className="w-full px-3.5 py-2.5 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 resize-y"
              />
            </div>

            <div>
              <label htmlFor="ev-category" className="block text-xs font-medium text-slate-300 mb-1.5">
                Category
              </label>
              <select
                id="ev-category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
              >
                {EVENT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="ev-capacity" className="block text-xs font-medium text-slate-300 mb-1.5">
                Maximum Capacity
              </label>
              <input
                id="ev-capacity"
                type="number"
                required
                min={1}
                max={100000}
                value={capacity}
                onChange={(e) => setCapacity(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm font-mono tabular-nums bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label htmlFor="ev-mode" className="block text-xs font-medium text-slate-300 mb-1.5">
                Event Format
              </label>
              <select
                id="ev-mode"
                value={eventMode}
                onChange={(e) => setEventMode(e.target.value as EventMode)}
                className="w-full px-3.5 py-2.5 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
              >
                <option value="offline">In-Person (Offline)</option>
                <option value="online">Online</option>
                <option value="hybrid">Hybrid</option>
              </select>
            </div>

            <div>
              <label htmlFor="ev-fee" className="block text-xs font-medium text-slate-300 mb-1.5">
                Entry Fee (INR · 0 for Free)
              </label>
              <input
                id="ev-fee"
                type="number"
                min={0}
                max={1000000}
                value={entryFee}
                onChange={(e) => setEntryFee(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm font-mono tabular-nums bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div className="md:col-span-2">
              <label htmlFor="ev-venue" className="block text-xs font-medium text-slate-300 mb-1.5">
                Venue / Location
              </label>
              <input
                id="ev-venue"
                type="text"
                required
                minLength={3}
                value={venue}
                onChange={(e) => setVenue(e.target.value)}
                placeholder="Convention Center, Hall B — Bengaluru"
                className="w-full px-3.5 py-2.5 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label htmlFor="ev-date" className="block text-xs font-medium text-slate-300 mb-1.5">
                Start Date &amp; Time
              </label>
              <input
                id="ev-date"
                type="datetime-local"
                required
                value={eventDate}
                onChange={(e) => setEventDate(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm font-mono bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label htmlFor="ev-end-date" className="block text-xs font-medium text-slate-300 mb-1.5">
                End Date &amp; Time (optional)
              </label>
              <input
                id="ev-end-date"
                type="datetime-local"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm font-mono bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label htmlFor="ev-deadline" className="block text-xs font-medium text-slate-300 mb-1.5">
                Registration Deadline
              </label>
              <input
                id="ev-deadline"
                type="datetime-local"
                required
                value={registrationDeadline}
                onChange={(e) => setRegistrationDeadline(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm font-mono bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label htmlFor="ev-tags" className="block text-xs font-medium text-slate-300 mb-1.5">
                Tags (comma-separated)
              </label>
              <input
                id="ev-tags"
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="Hackathon, AI, Workshop"
                className="w-full px-3.5 py-2.5 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>

            {isEditing && (
              <div className="md:col-span-2">
                <label htmlFor="ev-status" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Status
                </label>
                <select
                  id="ev-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as EventStatus)}
                  className="w-full px-3.5 py-2.5 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
                >
                  <option value="draft">Draft</option>
                  <option value="published">Published</option>
                  <option value="completed">Completed</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
            )}
          </div>

          {/* Cover Image Selection */}
          <div className="space-y-3 pt-4 border-t border-slate-800/80">
            <label htmlFor="ev-img" className="block text-xs font-medium text-slate-300">
              Event Cover Image
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {PRESET_EVENT_IMAGES.map((preset) => (
                <button
                  key={preset.url}
                  type="button"
                  onClick={() => setImageUrl(preset.url)}
                  className={`rounded-lg overflow-hidden border text-left transition-colors ${
                    imageUrl === preset.url ? 'border-indigo-500 ring-1 ring-indigo-500' : 'border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <img
                    src={preset.url}
                    alt={preset.label}
                    referrerPolicy="no-referrer"
                    className="w-full h-16 object-cover"
                  />
                  <p className="px-2 py-1 text-[11px] text-slate-300 truncate bg-[#070B14]">{preset.label}</p>
                </button>
              ))}
            </div>
            <input
              id="ev-img"
              type="text"
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              placeholder="Or enter a custom https:// image URL"
              className="w-full px-3.5 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-lg text-slate-300 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          {/* Interactive Timeline / Schedule Editor */}
          <div className="space-y-3 pt-4 border-t border-slate-800/80">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">Event Timeline Schedule</h3>
                <p className="text-xs text-slate-400">Displayed chronologically on the public event page.</p>
              </div>
              <button
                type="button"
                onClick={addScheduleRow}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Session
              </button>
            </div>

            <div className="space-y-3">
              {schedule.map((row, idx) => (
                <div
                  key={idx}
                  className="p-3.5 rounded-lg border border-slate-800/80 bg-[#070B14] grid grid-cols-1 sm:grid-cols-12 gap-3 items-start"
                >
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-slate-500 mb-1">Start</label>
                    <input
                      type="time"
                      value={row.startTime}
                      onChange={(e) => updateScheduleRow(idx, 'startTime', e.target.value)}
                      className="w-full px-2 py-1.5 text-xs font-mono bg-[#0D1322] border border-slate-800 rounded text-white focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-slate-500 mb-1">End</label>
                    <input
                      type="time"
                      value={row.endTime}
                      onChange={(e) => updateScheduleRow(idx, 'endTime', e.target.value)}
                      className="w-full px-2 py-1.5 text-xs font-mono bg-[#0D1322] border border-slate-800 rounded text-white focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div className="sm:col-span-7 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={row.title}
                        onChange={(e) => updateScheduleRow(idx, 'title', e.target.value)}
                        placeholder="Session title"
                        className="w-full px-2.5 py-1.5 text-xs bg-[#0D1322] border border-slate-800 rounded text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                      />
                      <input
                        type="text"
                        value={row.location || ''}
                        onChange={(e) => updateScheduleRow(idx, 'location', e.target.value)}
                        placeholder="Room / Stage (e.g., Hall A)"
                        className="w-full px-2.5 py-1.5 text-xs bg-[#0D1322] border border-slate-800 rounded text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                    <input
                      type="text"
                      value={row.description}
                      onChange={(e) => updateScheduleRow(idx, 'description', e.target.value)}
                      placeholder="Brief session description (optional)"
                      className="w-full px-2.5 py-1.5 text-xs bg-[#0D1322] border border-slate-800 rounded text-slate-300 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div className="sm:col-span-1 flex justify-end pt-1">
                    <button
                      type="button"
                      onClick={() => removeScheduleRow(idx)}
                      aria-label="Remove session"
                      className="p-1.5 text-slate-500 hover:text-rose-400 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-800/80 flex flex-wrap items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-300 hover:text-white transition-colors"
            >
              Cancel
            </button>
            {!isEditing && (
              <button
                type="submit"
                disabled={submitting}
                onClick={(e) => handleSubmit(e, 'draft')}
                className="px-4 py-2 text-sm font-medium text-slate-200 border border-slate-700 hover:bg-slate-800/60 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {submitting ? 'Saving...' : 'Save as Draft'}
              </button>
            )}
            <button
              type="submit"
              disabled={submitting}
              onClick={(e) => handleSubmit(e, isEditing ? status : 'published')}
              className="px-5 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? 'Saving...' : isEditing ? 'Save Changes' : 'Create & Publish'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
