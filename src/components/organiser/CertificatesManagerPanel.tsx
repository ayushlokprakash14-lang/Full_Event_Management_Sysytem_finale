import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Award, Ban, CheckCircle2, ExternalLink, RefreshCw, ShieldCheck } from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiRequest, formatEventDateTime } from '../../lib/api';
import type { CertificateTemplate, EventItem, OrganiserCertificateRecord } from '../../types';

interface CertificatesManagerPanelProps {
  events: EventItem[];
  selectedEventId: string;
  onSelectEvent: (id: string) => void;
}

const TEMPLATES: { id: CertificateTemplate; label: string; desc: string }[] = [
  { id: 'classic', label: 'Classic Navy', desc: 'Formal centered midnight border' },
  { id: 'modern', label: 'Modern Indigo', desc: 'Asymmetric left-rail editorial' },
  { id: 'minimal', label: 'Minimal Print', desc: 'High-contrast light print-ready' },
];

export function CertificatesManagerPanel({
  events,
  selectedEventId,
  onSelectEvent,
}: CertificatesManagerPanelProps) {
  const { notify, confirm } = useToast();
  const [records, setRecords] = useState<OrganiserCertificateRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<CertificateTemplate>('classic');
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadRecords = useCallback(async (eventId: string) => {
    if (!eventId) {
      setRecords([]);
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ records: OrganiserCertificateRecord[] }>(
        `/api/organiser/events/${eventId}/certificates`,
      );
      setRecords(res.records);
      const firstCert = res.records.find((r) => r.certificate)?.certificate;
      if (firstCert) {
        setSelectedTemplate(firstCert.template);
      }
    } catch (err) {
      notify('error', 'Failed to load certificates', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadRecords(selectedEventId);
  }, [selectedEventId, loadRecords]);

  const handleApplyTemplateToEvent = async (tpl: CertificateTemplate) => {
    setSelectedTemplate(tpl);
    if (!selectedEventId) return;
    try {
      await apiRequest(`/api/organiser/events/${selectedEventId}/certificates/template`, {
        method: 'PATCH',
        body: JSON.stringify({ template: tpl }),
      });
      await loadRecords(selectedEventId);
      notify('success', 'Template updated', `Applied "${tpl}" template to this event's certificates.`);
    } catch (err) {
      notify('error', 'Template update failed', err instanceof ApiError ? err.message : 'Please try again.');
    }
  };

  const handleIssue = async (record: OrganiserCertificateRecord) => {
    setBusyId(record.registrationId);
    try {
      const res = await apiRequest<{ certificateCode: string }>(
        `/api/organiser/events/${selectedEventId}/certificates/issue`,
        {
          method: 'POST',
          body: JSON.stringify({ registrationId: record.registrationId, template: selectedTemplate }),
        },
      );
      await loadRecords(selectedEventId);
      notify('success', 'Certificate issued', `Verification ID ${res.certificateCode} is now active.`);
    } catch (err) {
      notify('error', 'Cannot issue certificate', err instanceof ApiError ? err.message : 'Attendee must be checked in.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async (record: OrganiserCertificateRecord) => {
    if (!record.certificate) return;
    const ok = await confirm({
      title: `Revoke certificate ${record.certificate.certificateCode}?`,
      description: `This immediately marks ${record.participantName}'s certificate as revoked on the public verification portal and removes it from their active downloads.`,
      confirmLabel: 'Revoke Certificate',
      destructive: true,
    });
    if (!ok) return;

    setBusyId(record.registrationId);
    try {
      await apiRequest(`/api/organiser/certificates/${record.certificate.id}/revoke`, {
        method: 'PATCH',
        body: JSON.stringify({ reason: 'Revoked by event organiser' }),
      });
      await loadRecords(selectedEventId);
      notify('info', 'Certificate revoked', `${record.certificate.certificateCode} is no longer valid.`);
    } catch (err) {
      notify('error', 'Revocation failed', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setBusyId(null);
    }
  };

  if (events.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center space-y-2">
        <Award className="w-8 h-8 text-slate-500 mx-auto" />
        <p className="text-base font-medium text-white">No events yet</p>
        <p className="text-sm text-slate-400">Create an event to issue and verify digital participation certificates.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-display font-semibold text-white">Digital Certificate Governance</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Only authorised organisers can issue, update templates, or revoke certificates for verified checked-in attendees.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={selectedEventId}
            onChange={(e) => onSelectEvent(e.target.value)}
            aria-label="Select event for certificates"
            className="sm:w-64 px-3.5 py-2 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
          >
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title}
              </option>
            ))}
          </select>
          <Link
            to="/verify"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Public Verify Portal
          </Link>
        </div>
      </div>

      {/* Custom Template Selector */}
      <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-display font-semibold text-white">Certificate PDF Template</h3>
          <span className="text-xs text-slate-400">Applies to issued &amp; newly generated certificates</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => void handleApplyTemplateToEvent(tpl.id)}
              className={`p-3.5 rounded-lg border text-left transition-colors ${
                selectedTemplate === tpl.id
                  ? 'border-indigo-500 bg-indigo-950/30 text-white'
                  : 'border-slate-800 bg-[#070B14] text-slate-300 hover:border-slate-700'
              }`}
            >
              <p className="text-sm font-semibold">{tpl.label}</p>
              <p className="text-xs text-slate-400 mt-0.5">{tpl.desc}</p>
            </button>
          ))}
        </div>
      </div>

      {/* Attendee Certificate Eligibility Table */}
      <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-400">Loading attendee certificate status...</div>
        ) : records.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-400">
            No confirmed participants registered for this event yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-slate-400 border-b border-slate-800/80 bg-[#090E1A]">
                <tr>
                  <th className="px-5 py-3 font-medium">Attendee</th>
                  <th className="px-4 py-3 font-medium">Eligibility</th>
                  <th className="px-4 py-3 font-medium">Verification ID</th>
                  <th className="px-4 py-3 font-medium">Credential Status</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {records.map((rec) => {
                  const cert = rec.certificate;
                  return (
                    <tr key={rec.registrationId} className="hover:bg-slate-800/25 transition-colors">
                      <td className="px-5 py-3.5">
                        <p className="font-medium text-white">{rec.participantName}</p>
                        <p className="text-xs text-slate-400">{rec.participantEmail}</p>
                      </td>
                      <td className="px-4 py-3.5 text-xs">
                        {rec.checkedIn ? (
                          <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Eligible · Checked In
                          </span>
                        ) : (
                          <span className="text-slate-500">Ineligible (not checked in)</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-xs font-mono tabular-nums">
                        {cert ? (
                          <Link
                            to={`/verify/${cert.certificateCode}`}
                            className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200"
                          >
                            {cert.certificateCode}
                            <ExternalLink className="w-3 h-3" />
                          </Link>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-xs">
                        {!cert ? (
                          <span className="text-slate-500">Not issued</span>
                        ) : cert.status === 'active' ? (
                          <span className="text-emerald-400 font-medium capitalize">
                            Active · {cert.template}
                          </span>
                        ) : (
                          <div>
                            <span className="text-rose-400 font-medium">Revoked</span>
                            {cert.revokedAt && (
                              <p className="text-[11px] text-slate-500 tabular-nums">
                                {formatEventDateTime(cert.revokedAt)}
                              </p>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          {rec.checkedIn && (!cert || cert.status === 'revoked') && (
                            <button
                              type="button"
                              disabled={busyId === rec.registrationId}
                              onClick={() => void handleIssue(rec)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
                            >
                              {cert ? <RefreshCw className="w-3.5 h-3.5" /> : <Award className="w-3.5 h-3.5" />}
                              {cert ? 'Re-issue' : 'Issue PDF'}
                            </button>
                          )}
                          {cert && cert.status === 'active' && (
                            <button
                              type="button"
                              disabled={busyId === rec.registrationId}
                              onClick={() => void handleRevoke(rec)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-rose-300 border border-rose-500/40 hover:bg-rose-500/10 rounded-md transition-colors whitespace-nowrap"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              Revoke
                            </button>
                          )}
                          {!rec.checkedIn && !cert && <span className="text-xs text-slate-600">—</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
