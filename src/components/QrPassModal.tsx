import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, CheckCircle2, Copy, Download, MapPin, Calendar, User, X } from 'lucide-react';
import { formatEventDateTime } from '../lib/api';
import type { RegistrationItem } from '../types';

interface QrPassModalProps {
  registration: RegistrationItem;
  participantName: string;
  onClose: () => void;
}

export function QrPassModal({ registration, participantName, onClose }: QrPassModalProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  const qrPayload = registration.qrToken || '';

  useEffect(() => {
    if (!qrPayload) return;
    let active = true;
    QRCode.toDataURL(qrPayload, {
      width: 320,
      margin: 2,
      color: { dark: '#070B14', light: '#FFFFFF' },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [qrPayload]);

  const handleCopyToken = async () => {
    if (!qrPayload) return;
    try {
      await navigator.clipboard.writeText(qrPayload);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked in sandbox fallback ignored gracefully
    }
  };

  const handleDownloadPass = async () => {
    if (!qrDataUrl || !registration.event) return;

    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 520;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Midnight navy pass card background
    ctx.fillStyle = '#070B14';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Subtle indigo top accent bar
    const grad = ctx.createLinearGradient(0, 0, canvas.width, 0);
    grad.addColorStop(0, '#4F46E5');
    grad.addColorStop(1, '#3B82F6');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, 8);

    // Inner panel border
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 2;
    ctx.strokeRect(24, 28, canvas.width - 48, canvas.height - 56);

    // Brand mark
    ctx.fillStyle = '#818CF8';
    ctx.font = '600 18px sans-serif';
    ctx.fillText('JUSTEVENT  ·  OFFICIAL ENTRY PASS', 56, 76);

    // Event title (wrapped cleanly)
    ctx.fillStyle = '#F8FAFC';
    ctx.font = '700 32px sans-serif';
    const titleWords = registration.event.title.split(' ');
    let line = '';
    let y = 132;
    for (const word of titleWords) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > 500 && line) {
        ctx.fillText(line, 56, y);
        line = word;
        y += 40;
      } else {
        line = test;
      }
    }
    if (line) ctx.fillText(line, 56, y);

    // Details
    const infoStart = Math.max(220, y + 48);
    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 14px sans-serif';
    ctx.fillText('ATTENDEE', 56, infoStart);
    ctx.fillStyle = '#F1F5F9';
    ctx.font = '600 22px sans-serif';
    ctx.fillText(participantName, 56, infoStart + 28);

    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 14px sans-serif';
    ctx.fillText('DATE & TIME', 56, infoStart + 76);
    ctx.fillStyle = '#E2E8F0';
    ctx.font = '500 18px sans-serif';
    ctx.fillText(formatEventDateTime(registration.event.eventDate), 56, infoStart + 102);

    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 14px sans-serif';
    ctx.fillText('VENUE', 56, infoStart + 144);
    ctx.fillStyle = '#E2E8F0';
    ctx.font = '500 18px sans-serif';
    ctx.fillText(registration.event.venue.slice(0, 48), 56, infoStart + 170);

    // Pass ID footer
    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 14px monospace';
    ctx.fillText(`PASS ID: ${registration.registrationCode}`, 56, 464);

    // Right-side white QR frame
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(610, 76, 290, 290);

    const qrImg = new Image();
    qrImg.onload = () => {
      ctx.drawImage(qrImg, 622, 88, 266, 266);

      ctx.fillStyle = '#94A3B8';
      ctx.font = '500 13px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('SCAN AT ENTRY GATE', 755, 404);
      ctx.fillStyle = '#64748B';
      ctx.font = '400 11px monospace';
      ctx.fillText(registration.registrationCode, 755, 426);

      const link = document.createElement('a');
      link.download = `JustEvent-Pass-${registration.registrationCode}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    };
    qrImg.src = qrDataUrl;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Digital QR Entry Pass"
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-[#0D1322] overflow-hidden shadow-2xl">
        {/* Header bar */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800/80">
          <div>
            <p className="text-xs font-medium text-indigo-400">Digital QR Entry Pass</p>
            <p className="text-sm font-mono text-slate-300 tabular-nums mt-0.5">{registration.registrationCode}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close pass modal"
            className="p-2 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800/60 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Pass body */}
        <div className="p-6 space-y-6">
          <div className="flex flex-col sm:flex-row gap-6 items-center">
            <div className="bg-white p-3.5 rounded-xl shrink-0">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR entry code for ${registration.event?.title || 'event'}`}
                  className="w-44 h-44 block"
                />
              ) : (
                <div className="w-44 h-44 flex items-center justify-center text-slate-600 text-xs">
                  Generating QR...
                </div>
              )}
            </div>

            <div className="flex-1 min-w-0 space-y-3.5 text-left w-full">
              <div>
                <h3 className="text-lg font-semibold text-white leading-snug">
                  {registration.event?.title || 'Event Pass'}
                </h3>
                <div className="mt-1.5 flex items-center gap-2 text-xs">
                  {registration.checkedIn ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Checked In {registration.checkedInAt ? `· ${new Date(registration.checkedInAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Confirmed Seat · Ready for Scan
                    </span>
                  )}
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-800/80 text-sm">
                <div className="flex items-start gap-2.5 text-slate-300">
                  <User className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                  <span className="truncate font-medium">{participantName}</span>
                </div>
                {registration.event && (
                  <>
                    <div className="flex items-start gap-2.5 text-slate-300">
                      <Calendar className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                      <span className="tabular-nums">{formatEventDateTime(registration.event.eventDate)}</span>
                    </div>
                    <div className="flex items-start gap-2.5 text-slate-300">
                      <MapPin className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                      <span>{registration.event.venue}</span>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Secure token readout + copy for manual/demo scan */}
          <div className="pt-4 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-slate-400">Encrypted Verification Token</p>
              <p className="text-xs font-mono text-slate-300 truncate mt-0.5">{qrPayload}</p>
            </div>
            <button
              type="button"
              onClick={handleCopyToken}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white border border-slate-700 rounded-lg hover:bg-slate-800/70 transition-colors whitespace-nowrap shrink-0"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy Token'}
            </button>
          </div>
        </div>

        {/* Footer actions */}
        <div className="px-6 py-4 bg-[#090E1A] border-t border-slate-800/80 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            Close
          </button>
          <button
            type="button"
            onClick={handleDownloadPass}
            disabled={!qrDataUrl}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            Download PNG Pass
          </button>
        </div>
      </div>
    </div>
  );
}
