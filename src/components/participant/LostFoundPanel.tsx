import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Clock, Image as ImageIcon, PackageSearch, Upload } from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiRequest, formatRelativeTime } from '../../lib/api';
import type { EventItem, LostFoundItem, LostFoundType } from '../../types';

interface LostFoundPanelProps {
  events: EventItem[];
}

export function LostFoundPanel({ events }: LostFoundPanelProps) {
  const { notify } = useToast();
  const [items, setItems] = useState<LostFoundItem[]>([]);
  const [filterEventId, setFilterEventId] = useState('all');
  const [loading, setLoading] = useState(true);

  const [eventId, setEventId] = useState(events[0]?.id || '');
  const [reportType, setReportType] = useState<LostFoundType>('lost');
  const [itemName, setItemName] = useState('');
  const [description, setDescription] = useState('');
  const [locationHint, setLocationHint] = useState('');
  const [contactNote, setContactNote] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadItems = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: LostFoundItem[] }>(
        `/api/lost-found?eventId=${encodeURIComponent(filterEventId)}`,
      );
      setItems(res.items);
    } catch (err) {
      notify('error', 'Unable to load Lost & Found', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setLoading(false);
    }
  }, [filterEventId, notify]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  useEffect(() => {
    if (!eventId && events[0]) setEventId(events[0].id);
  }, [events, eventId]);

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      notify('error', 'Unsupported file format', 'Please upload a PNG, JPEG, or WEBP image.');
      return;
    }
    if (file.size > 650_000) {
      notify('error', 'Image too large', 'Please select a photo smaller than 650KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setPhotoUrl(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventId) return;
    setSubmitting(true);
    try {
      await apiRequest('/api/lost-found', {
        method: 'POST',
        body: JSON.stringify({ eventId, reportType, itemName, description, locationHint, contactNote, photoUrl }),
      });
      setItemName('');
      setDescription('');
      setLocationHint('');
      setContactNote('');
      setPhotoUrl('');
      await loadItems();
      notify('success', 'Report submitted for moderation', 'The event organiser will review and update your item status.');
    } catch (err) {
      notify('error', 'Submission failed', err instanceof ApiError ? err.message : 'Please verify your inputs.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <form
        onSubmit={handleSubmit}
        className="lg:col-span-5 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 space-y-4"
      >
        <div>
          <h2 className="text-base font-display font-semibold text-white">Report a Lost or Found Item</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Reports are moderated by event organisers. Private pickup notes are never shown to other attendees.
          </p>
        </div>

        <div className="grid grid-cols-2 p-1 rounded-lg bg-[#070B14] border border-slate-800">
          <button
            type="button"
            onClick={() => setReportType('lost')}
            className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
              reportType === 'lost' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Lost Item
          </button>
          <button
            type="button"
            onClick={() => setReportType('found')}
            className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
              reportType === 'found' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Found Item
          </button>
        </div>

        <div>
          <label htmlFor="lf-event" className="block text-xs font-medium text-slate-300 mb-1.5">
            Associated Event
          </label>
          <select
            id="lf-event"
            required
            value={eventId}
            onChange={(e) => setEventId(e.target.value)}
            className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
          >
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="lf-name" className="block text-xs font-medium text-slate-300 mb-1.5">
            Item Name
          </label>
          <input
            id="lf-name"
            type="text"
            required
            minLength={2}
            maxLength={100}
            value={itemName}
            onChange={(e) => setItemName(e.target.value)}
            placeholder="Black leather notebook / USB-C charger"
            className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
          />
        </div>

        <div>
          <label htmlFor="lf-desc" className="block text-xs font-medium text-slate-300 mb-1.5">
            Description
          </label>
          <textarea
            id="lf-desc"
            required
            minLength={5}
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Distinguishing details, color, or stickers..."
            className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 resize-y"
          />
        </div>

        <div>
          <label htmlFor="lf-loc" className="block text-xs font-medium text-slate-300 mb-1.5">
            Last Seen / Found Location
          </label>
          <input
            id="lf-loc"
            type="text"
            value={locationHint}
            onChange={(e) => setLocationHint(e.target.value)}
            placeholder="Hall A front row, near check-in desk"
            className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
          />
        </div>

        <div>
          <label htmlFor="lf-contact" className="block text-xs font-medium text-slate-300 mb-1.5">
            Private Contact Note for Organiser Only (optional)
          </label>
          <input
            id="lf-contact"
            type="text"
            value={contactNote}
            onChange={(e) => setContactNote(e.target.value)}
            placeholder="Hidden from public; visible only to event staff"
            className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
          />
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-medium text-slate-300">Photograph (optional)</label>
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 border border-slate-700 hover:bg-slate-800/60 rounded-lg cursor-pointer transition-colors whitespace-nowrap shrink-0">
              <Upload className="w-3.5 h-3.5" />
              Upload Photo
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handlePhotoUpload} className="hidden" />
            </label>
            <input
              type="text"
              value={photoUrl.startsWith('data:') ? 'Uploaded image attached' : photoUrl}
              onChange={(e) => setPhotoUrl(e.target.value)}
              placeholder="Or paste https:// photo URL"
              className="flex-1 min-w-0 px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-lg text-slate-300 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>
          {photoUrl && (
            <div className="flex items-center gap-3 pt-1">
              <img src={photoUrl} alt="Attached item preview" referrerPolicy="no-referrer" className="w-16 h-12 object-cover rounded border border-slate-800" />
              <button type="button" onClick={() => setPhotoUrl('')} className="text-xs text-rose-400 hover:text-rose-300">
                Remove photo
              </button>
            </div>
          )}
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors"
        >
          {submitting ? 'Submitting...' : 'Submit Report'}
        </button>
      </form>

      <div className="lg:col-span-7 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-display font-semibold text-white">Event Lost &amp; Found Board</h3>
          <select
            aria-label="Filter lost and found by event"
            value={filterEventId}
            onChange={(e) => setFilterEventId(e.target.value)}
            className="px-3 py-1.5 text-xs bg-[#0D1322] border border-slate-800 rounded-lg text-white"
          >
            <option value="all">All Events</option>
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
            <p className="text-sm font-medium text-white">No Lost &amp; Found reports yet</p>
            <p className="text-xs text-slate-400">Approved reports and your own pending submissions appear here.</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800/80 bg-[#0D1322]">
            {items.map((item) => (
              <article key={item.id} className="p-5 flex flex-col sm:flex-row gap-4">
                <div className="w-full sm:w-28 h-24 rounded-lg border border-slate-800 bg-[#070B14] overflow-hidden shrink-0 flex items-center justify-center">
                  {item.photoUrl ? (
                    <img src={item.photoUrl} alt={item.itemName} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                  ) : (
                    <ImageIcon className="w-6 h-6 text-slate-600" />
                  )}
                </div>
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className={`font-semibold uppercase ${item.reportType === 'lost' ? 'text-rose-400' : 'text-indigo-400'}`}>
                      {item.reportType}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span
                      className={`inline-flex items-center gap-1 capitalize font-medium ${
                        item.status === 'returned'
                          ? 'text-emerald-400'
                          : item.status === 'pending'
                            ? 'text-amber-400'
                            : 'text-slate-300'
                      }`}
                    >
                      {item.status === 'returned' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
                      {item.status}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-slate-400">{item.eventTitle}</span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-slate-500 tabular-nums">{formatRelativeTime(item.createdAt)}</span>
                  </div>
                  <h4 className="text-sm font-semibold text-white">{item.itemName}</h4>
                  <p className="text-xs text-slate-300 leading-relaxed">{item.description}</p>
                  {item.locationHint && (
                    <p className="text-xs text-slate-400">Location: {item.locationHint}</p>
                  )}
                  {item.moderationNote && (
                    <p className="text-xs text-indigo-300 pt-1">Organiser Desk Note: {item.moderationNote}</p>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
