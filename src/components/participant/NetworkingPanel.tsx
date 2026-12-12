import React, { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  Check,
  Flag,
  Search,
  Shield,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiRequest } from '../../lib/api';
import type { NetworkingConnection, NetworkingPeer, NetworkingProfile, NetworkingVisibility } from '../../types';

export function NetworkingPanel() {
  const { notify, confirm } = useToast();

  const [profile, setProfile] = useState<NetworkingProfile | null>(null);
  const [peers, setPeers] = useState<NetworkingPeer[]>([]);
  const [connections, setConnections] = useState<NetworkingConnection[]>([]);
  const [blockedUsers, setBlockedUsers] = useState<{ userId: string; fullName: string; createdAt: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingProfile, setSavingProfile] = useState(false);

  // Editable profile fields
  const [optedIn, setOptedIn] = useState(false);
  const [visibility, setVisibility] = useState<NetworkingVisibility>('event_attendees');
  const [headline, setHeadline] = useState('');
  const [roleTitle, setRoleTitle] = useState('');
  const [company, setCompany] = useState('');
  const [bio, setBio] = useState('');
  const [interestsInput, setInterestsInput] = useState('');

  // Discovery filters
  const [search, setSearch] = useState('');
  const [interestFilter, setInterestFilter] = useState('');

  // Report modal state
  const [reportingPeer, setReportingPeer] = useState<NetworkingPeer | null>(null);
  const [reportReason, setReportReason] = useState('Spam or unsolicited sales');
  const [reportDetails, setReportDetails] = useState('');
  const [reportAlsoBlock, setReportAlsoBlock] = useState(true);

  const loadAll = useCallback(async () => {
    try {
      const [profRes, discRes, connRes, blockRes] = await Promise.all([
        apiRequest<{ profile: NetworkingProfile }>('/api/networking/profile'),
        apiRequest<{ peers: NetworkingPeer[]; optedIn: boolean }>(
          `/api/networking/discover?search=${encodeURIComponent(search)}&interest=${encodeURIComponent(interestFilter)}`,
        ),
        apiRequest<{ connections: NetworkingConnection[] }>('/api/networking/connections'),
        apiRequest<{ blocked: { userId: string; fullName: string; createdAt: string }[] }>('/api/networking/blocks'),
      ]);
      setProfile(profRes.profile);
      setOptedIn(profRes.profile.optedIn);
      setVisibility(profRes.profile.visibility);
      setHeadline(profRes.profile.headline);
      setRoleTitle(profRes.profile.roleTitle);
      setCompany(profRes.profile.company);
      setBio(profRes.profile.bio);
      setInterestsInput(profRes.profile.interests.join(', '));
      setPeers(discRes.peers);
      setConnections(connRes.connections);
      setBlockedUsers(blockRes.blocked);
    } catch (err) {
      notify('error', 'Failed to load networking', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setLoading(false);
    }
  }, [search, interestFilter, notify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const interests = interestsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await apiRequest('/api/networking/profile', {
        method: 'PUT',
        body: JSON.stringify({ optedIn, visibility, headline, roleTitle, company, bio, interests }),
      });
      await loadAll();
      notify('success', 'Networking preferences saved', optedIn ? 'Your profile is active according to your visibility setting.' : 'You have opted out of attendee networking.');
    } catch (err) {
      notify('error', 'Save failed', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleConnect = async (peer: NetworkingPeer) => {
    try {
      await apiRequest('/api/networking/connect', {
        method: 'POST',
        body: JSON.stringify({
          recipientId: peer.userId,
          eventId: peer.sharedEvents[0]?.id || null,
          message: `Hi ${peer.fullName.split(' ')[0]}, I'd love to connect through JustEvent.`,
        }),
      });
      await loadAll();
      notify('success', 'Intro request sent', `Request sent to ${peer.fullName}.`);
    } catch (err) {
      notify('error', 'Request failed', err instanceof ApiError ? err.message : 'Unable to send request.');
    }
  };

  const handleRespondConnection = async (connId: string, status: 'accepted' | 'declined') => {
    try {
      await apiRequest(`/api/networking/connections/${connId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await loadAll();
      notify('info', status === 'accepted' ? 'Connection accepted' : 'Request declined');
    } catch (err) {
      notify('error', 'Action failed', err instanceof ApiError ? err.message : 'Please try again.');
    }
  };

  const handleBlock = async (peer: NetworkingPeer) => {
    const ok = await confirm({
      title: `Block ${peer.fullName}?`,
      description: 'They will no longer see your networking profile or be able to send you connection requests, and any active requests will be removed.',
      confirmLabel: 'Block User',
      destructive: true,
    });
    if (!ok) return;

    try {
      await apiRequest('/api/networking/block', {
        method: 'POST',
        body: JSON.stringify({ userId: peer.userId }),
      });
      await loadAll();
      notify('info', 'User blocked', `${peer.fullName} has been hidden from your directory.`);
    } catch (err) {
      notify('error', 'Block failed', err instanceof ApiError ? err.message : 'Please try again.');
    }
  };

  const handleUnblock = async (userId: string) => {
    try {
      await apiRequest(`/api/networking/block/${userId}`, { method: 'DELETE' });
      await loadAll();
      notify('info', 'User unblocked');
    } catch (err) {
      notify('error', 'Unblock failed', err instanceof ApiError ? err.message : 'Please try again.');
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportingPeer) return;
    try {
      await apiRequest('/api/networking/report', {
        method: 'POST',
        body: JSON.stringify({
          userId: reportingPeer.userId,
          reason: reportReason,
          details: reportDetails,
          alsoBlock: reportAlsoBlock,
        }),
      });
      setReportingPeer(null);
      setReportDetails('');
      await loadAll();
      notify('success', 'Safety report submitted', 'Thank you. Our moderation log has recorded your report.');
    } catch (err) {
      notify('error', 'Report failed', err instanceof ApiError ? err.message : 'Please try again.');
    }
  };

  if (loading) {
    return <div className="h-64 rounded-xl border border-slate-800 bg-[#0D1322] animate-pulse" />;
  }

  return (
    <div className="space-y-8">
      {/* Privacy & Profile Configuration */}
      <form
        onSubmit={handleSaveProfile}
        className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-800/80">
          <div>
            <h2 className="text-base font-display font-semibold text-white flex items-center gap-2">
              <Shield className="w-4 h-4 text-indigo-400" />
              Networking Opt-In &amp; Privacy Controls
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Private contact details (email, pass codes) are never exposed in attendee discovery.
            </p>
          </div>

          <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={optedIn}
              onChange={(e) => setOptedIn(e.target.checked)}
              className="w-4 h-4 accent-indigo-600 rounded"
            />
            <span className="text-sm font-medium text-white">Opt in to Attendee Networking</span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="net-vis" className="block text-xs font-medium text-slate-300 mb-1.5">
              Visibility Scope
            </label>
            <select
              id="net-vis"
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as NetworkingVisibility)}
              className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
            >
              <option value="event_attendees">Shared Event Attendees Only</option>
              <option value="all_participants">All Opted-In Participants</option>
              <option value="hidden">Hidden (Paused)</option>
            </select>
          </div>

          <div>
            <label htmlFor="net-role" className="block text-xs font-medium text-slate-300 mb-1.5">
              Role / Title
            </label>
            <input
              id="net-role"
              type="text"
              value={roleTitle}
              onChange={(e) => setRoleTitle(e.target.value)}
              placeholder="Staff Backend Engineer"
              className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label htmlFor="net-company" className="block text-xs font-medium text-slate-300 mb-1.5">
              Company / Organization
            </label>
            <input
              id="net-company"
              type="text"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              placeholder="Northstar Systems"
              className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="md:col-span-2">
            <label htmlFor="net-interests" className="block text-xs font-medium text-slate-300 mb-1.5">
              Interests (comma-separated for matching)
            </label>
            <input
              id="net-interests"
              type="text"
              value={interestsInput}
              onChange={(e) => setInterestsInput(e.target.value)}
              placeholder="Distributed Systems, Security, Design Systems, AI Infrastructure"
              className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label htmlFor="net-headline" className="block text-xs font-medium text-slate-300 mb-1.5">
              Short Headline
            </label>
            <input
              id="net-headline"
              type="text"
              value={headline}
              onChange={(e) => setHeadline(e.target.value)}
              placeholder="Open to discussing API reliability"
              className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="md:col-span-3">
            <label htmlFor="net-bio" className="block text-xs font-medium text-slate-300 mb-1.5">
              Brief Bio (optional)
            </label>
            <input
              id="net-bio"
              type="text"
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="What you are building or hoping to discuss at upcoming events..."
              className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingProfile}
            className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors"
          >
            {savingProfile ? 'Saving...' : 'Save Networking Preferences'}
          </button>
        </div>
      </form>

      {/* Discovery & Connections */}
      {!profile?.optedIn ? (
        <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-10 text-center space-y-2">
          <Users className="w-8 h-8 text-slate-500 mx-auto" />
          <p className="text-base font-medium text-white">Opt in above to discover peers by interest</p>
          <p className="text-sm text-slate-400">
            Attendee networking is strictly opt-in. Enable it and save your preferences to browse and connect safely.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Peer directory */}
          <div className="lg:col-span-8 space-y-4">
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search peers by name, role, or company..."
                  className="w-full pl-9 pr-3.5 py-2 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                />
              </div>
              <input
                type="text"
                value={interestFilter}
                onChange={(e) => setInterestFilter(e.target.value)}
                placeholder="Filter by interest (e.g. Security)"
                className="sm:w-56 px-3.5 py-2 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>

            {peers.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-10 text-center text-sm text-slate-400">
                No matching opted-in attendees found for your current filters and visibility rules.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800/80 bg-[#0D1322]">
                {peers.map((peer) => (
                  <div key={peer.userId} className="p-5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-display font-semibold text-white">{peer.fullName}</h3>
                          {peer.isDemo && (
                            <span className="text-[11px] font-medium text-slate-500">· Demo Profile</span>
                          )}
                        </div>
                        {(peer.roleTitle || peer.company) && (
                          <p className="text-xs text-slate-400 mt-0.5">
                            {[peer.roleTitle, peer.company].filter(Boolean).join(' · ')}
                          </p>
                        )}
                        {peer.headline && <p className="text-sm text-slate-200 mt-1.5">{peer.headline}</p>}
                        {peer.bio && <p className="text-xs text-slate-400 mt-1 leading-relaxed">{peer.bio}</p>}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {peer.connectionStatus === 'none' && (
                          <button
                            type="button"
                            onClick={() => void handleConnect(peer)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors whitespace-nowrap"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            Connect
                          </button>
                        )}
                        {peer.connectionStatus === 'pending_sent' && (
                          <span className="text-xs text-amber-400 font-medium">Request Sent</span>
                        )}
                        {peer.connectionStatus === 'accepted' && (
                          <span className="text-xs text-emerald-400 font-medium">Connected</span>
                        )}
                        <button
                          type="button"
                          onClick={() => setReportingPeer(peer)}
                          title="Report user"
                          aria-label={`Report ${peer.fullName}`}
                          className="p-1.5 text-slate-500 hover:text-amber-400 rounded-lg hover:bg-slate-800/60 transition-colors"
                        >
                          <Flag className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleBlock(peer)}
                          title="Block user"
                          aria-label={`Block ${peer.fullName}`}
                          className="p-1.5 text-slate-500 hover:text-rose-400 rounded-lg hover:bg-slate-800/60 transition-colors"
                        >
                          <Ban className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                      {peer.interests.length > 0 && (
                        <span>
                          <span className="text-slate-500">Interests:</span>{' '}
                          <span className="text-indigo-300">{peer.interests.join(' · ')}</span>
                        </span>
                      )}
                      {peer.sharedEvents.length > 0 && (
                        <span>
                          <span className="text-slate-500">Shared events:</span>{' '}
                          {peer.sharedEvents.map((e) => e.title).join(', ')}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right sidebar: Connection requests & Blocked users */}
          <div className="lg:col-span-4 space-y-6">
            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800/80">
                <h3 className="text-sm font-display font-semibold text-white">Connections &amp; Requests</h3>
              </div>
              {connections.length === 0 ? (
                <p className="p-5 text-xs text-slate-400">No connection requests yet.</p>
              ) : (
                <div className="divide-y divide-slate-800/70">
                  {connections.map((c) => (
                    <div key={c.id} className="p-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-medium text-white truncate">{c.otherUserName}</p>
                        <span
                          className={`text-xs capitalize ${
                            c.status === 'accepted'
                              ? 'text-emerald-400'
                              : c.status === 'declined'
                                ? 'text-slate-500'
                                : 'text-amber-400'
                          }`}
                        >
                          {c.status}
                        </span>
                      </div>
                      {c.message && <p className="text-xs text-slate-400">{c.message}</p>}
                      {c.direction === 'received' && c.status === 'pending' && (
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => void handleRespondConnection(c.id, 'accepted')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-500 rounded transition-colors"
                          >
                            <Check className="w-3 h-3" />
                            Accept
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRespondConnection(c.id, 'declined')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-300 border border-slate-700 hover:bg-slate-800 rounded transition-colors"
                          >
                            <X className="w-3 h-3" />
                            Decline
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {blockedUsers.length > 0 && (
              <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-800/80">
                  <h3 className="text-sm font-display font-semibold text-white">Blocked Attendees</h3>
                </div>
                <div className="divide-y divide-slate-800/70">
                  {blockedUsers.map((b) => (
                    <div key={b.userId} className="px-5 py-3 flex items-center justify-between gap-2 text-xs">
                      <span className="text-slate-300">{b.fullName}</span>
                      <button
                        type="button"
                        onClick={() => void handleUnblock(b.userId)}
                        className="text-indigo-400 hover:text-indigo-300 font-medium"
                      >
                        Unblock
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Safety Report Modal */}
      {reportingPeer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={handleSubmitReport}
            className="w-full max-w-md rounded-xl border border-slate-800 bg-[#0D1322] p-6 space-y-4 shadow-2xl"
          >
            <h3 className="text-base font-display font-semibold text-white">Report {reportingPeer.fullName}</h3>
            <div>
              <label htmlFor="rep-reason" className="block text-xs font-medium text-slate-300 mb-1.5">
                Reason
              </label>
              <select
                id="rep-reason"
                value={reportReason}
                onChange={(e) => setReportReason(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white"
              >
                <option value="Spam or unsolicited sales">Spam or unsolicited sales</option>
                <option value="Harassment or inappropriate conduct">Harassment or inappropriate conduct</option>
                <option value="Impersonation or misleading profile">Impersonation or misleading profile</option>
                <option value="Other safety concern">Other safety concern</option>
              </select>
            </div>
            <div>
              <label htmlFor="rep-details" className="block text-xs font-medium text-slate-300 mb-1.5">
                Additional Details (optional)
              </label>
              <textarea
                id="rep-details"
                rows={3}
                value={reportDetails}
                onChange={(e) => setReportDetails(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white"
              />
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={reportAlsoBlock}
                onChange={(e) => setReportAlsoBlock(e.target.checked)}
                className="accent-indigo-600"
              />
              Also block this attendee immediately
            </label>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setReportingPeer(null)}
                className="px-4 py-2 text-xs font-medium text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 rounded-lg"
              >
                Submit Report
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
