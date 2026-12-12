import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Ban, CheckCircle2, Search, ShieldCheck, XCircle } from 'lucide-react';
import { formatEventDate, formatEventDateTime } from '../lib/api';
import type { CertificateVerificationResult } from '../types';

export function VerifyCertificatePage() {
  const { code } = useParams<{ code?: string }>();
  const navigate = useNavigate();

  const [inputCode, setInputCode] = useState(code || '');
  const [result, setResult] = useState<CertificateVerificationResult | null>(null);
  const [loading, setLoading] = useState(false);

  const verifyCode = useCallback(async (lookup: string) => {
    const cleaned = lookup.trim();
    if (!cleaned) return;
    setLoading(true);
    try {
      const response = await fetch(`/api/certificates/verify/${encodeURIComponent(cleaned)}`);
      const data = (await response.json()) as CertificateVerificationResult;
      setResult(data);
    } catch {
      setResult({ found: false, valid: false, status: 'not_found' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (code) {
      setInputCode(code);
      void verifyCode(code);
    } else {
      setResult(null);
    }
  }, [code, verifyCode]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = inputCode.trim().toUpperCase();
    if (!cleaned) return;
    navigate(`/verify/${encodeURIComponent(cleaned)}`);
  };

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 flex flex-col">
      <header className="border-b border-slate-800/80 bg-[#070B14]/90 backdrop-blur-md">
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between gap-4">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm font-medium text-slate-300 hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to JustEvent
          </Link>
          <span className="text-base font-display font-bold text-white">Credential Verification</span>
        </div>
      </header>

      <main className="flex-1 max-w-2xl w-full mx-auto px-6 py-14 space-y-8">
        <div className="space-y-2 text-center">
          <ShieldCheck className="w-9 h-9 text-indigo-400 mx-auto" />
          <h1 className="text-2xl sm:text-3xl font-display font-bold text-white tracking-tight">
            Verify Digital Certificate
          </h1>
          <p className="text-sm text-slate-400">
            Enter a unique JustEvent verification ID (e.g. <span className="font-mono text-slate-300">JE-CERT-XXXXXXXX</span>) to confirm authenticity and current status.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={inputCode}
              onChange={(e) => setInputCode(e.target.value)}
              placeholder="JE-CERT-AB12CD34"
              required
              className="w-full pl-10 pr-4 py-3 text-sm font-mono uppercase bg-[#0D1322] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="px-6 py-3 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {loading ? 'Verifying...' : 'Verify ID'}
          </button>
        </form>

        {result && (
          <section className="rounded-2xl border border-slate-800 bg-[#0D1322] overflow-hidden">
            {result.status === 'active' && result.certificate ? (
              <div className="p-6 sm:p-8 space-y-6">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-base font-display font-semibold text-emerald-400">
                      Valid &amp; Active Certificate
                    </p>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Verified directly against the JustEvent registry.
                    </p>
                  </div>
                </div>

                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-slate-800/80 text-sm">
                  <div>
                    <dt className="text-xs text-slate-500">Recipient</dt>
                    <dd className="font-semibold text-white mt-0.5">{result.certificate.participantName}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Verification ID</dt>
                    <dd className="font-mono text-indigo-300 tabular-nums mt-0.5">
                      {result.certificate.certificateCode}
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-slate-500">Event</dt>
                    <dd className="font-semibold text-white mt-0.5">{result.certificate.eventTitle}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Event Date &amp; Venue</dt>
                    <dd className="text-slate-300 mt-0.5 tabular-nums">
                      {formatEventDate(result.certificate.eventDate)} · {result.certificate.venue}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Issued By</dt>
                    <dd className="text-slate-300 mt-0.5">
                      {result.certificate.organiserName}
                      {result.certificate.organiserOrganization
                        ? ` (${result.certificate.organiserOrganization})`
                        : ''}
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-slate-500">Issued On</dt>
                    <dd className="text-slate-400 text-xs font-mono tabular-nums mt-0.5">
                      {formatEventDateTime(result.certificate.issuedAt)}
                    </dd>
                  </div>
                </dl>
              </div>
            ) : result.status === 'revoked' && result.certificate ? (
              <div className="p-6 sm:p-8 space-y-5">
                <div className="flex items-start gap-3">
                  <Ban className="w-6 h-6 text-rose-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-base font-display font-semibold text-rose-400">Certificate Revoked</p>
                    <p className="text-xs text-slate-400 mt-0.5">
                      This verification ID was revoked by the issuing organiser and is no longer valid.
                    </p>
                  </div>
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-slate-800/80 text-sm">
                  <div>
                    <dt className="text-xs text-slate-500">Verification ID</dt>
                    <dd className="font-mono text-slate-300 mt-0.5">{result.certificate.certificateCode}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Revoked At</dt>
                    <dd className="text-xs font-mono text-rose-300 tabular-nums mt-0.5">
                      {result.certificate.revokedAt ? formatEventDateTime(result.certificate.revokedAt) : '—'}
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-slate-500">Reason</dt>
                    <dd className="text-slate-300 mt-0.5">
                      {result.certificate.revokedReason || 'Revoked by organiser'}
                    </dd>
                  </div>
                </dl>
              </div>
            ) : (
              <div className="p-8 text-center space-y-2">
                <XCircle className="w-7 h-7 text-rose-400 mx-auto" />
                <p className="text-base font-semibold text-white">Certificate Not Found</p>
                <p className="text-sm text-slate-400">
                  No certificate matches <span className="font-mono text-slate-200">{code || inputCode}</span>. Please double-check the verification ID printed on the PDF.
                </p>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
