import { Link } from 'react-router-dom';
import { Award, Download, ExternalLink, FileText, X } from 'lucide-react';
import { formatEventDate } from '../lib/api';
import { downloadCertificatePdf } from '../lib/pdfExport';
import type { CertificateItem } from '../types';

interface CertificateModalProps {
  certificate: CertificateItem;
  onClose: () => void;
}

export function CertificateModal({ certificate, onClose }: CertificateModalProps) {
  const tpl = certificate.template || 'classic';

  const handleDownloadPng = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 840;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const isLight = tpl === 'minimal';
    ctx.fillStyle = isLight ? '#F8FAFC' : tpl === 'modern' ? '#0D1322' : '#070B14';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (tpl === 'modern') {
      ctx.fillStyle = '#4F46E5';
      ctx.fillRect(0, 0, 24, canvas.height);
    }

    ctx.strokeStyle = isLight ? '#0F172A' : '#334155';
    ctx.lineWidth = 3;
    ctx.strokeRect(42, 36, canvas.width - 78, canvas.height - 72);

    ctx.strokeStyle = '#4F46E5';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(54, 48, canvas.width - 102, canvas.height - 96);

    ctx.textAlign = 'center';
    ctx.fillStyle = '#6366F1';
    ctx.font = '600 18px sans-serif';
    ctx.fillText('JUSTEVENT  ·  CERTIFICATE OF PARTICIPATION', 600, 140);

    ctx.fillStyle = isLight ? '#475569' : '#94A3B8';
    ctx.font = '400 20px sans-serif';
    ctx.fillText('This certifies that', 600, 220);

    ctx.fillStyle = isLight ? '#0F172A' : '#F8FAFC';
    ctx.font = '700 54px sans-serif';
    ctx.fillText(certificate.participantName, 600, 300);

    ctx.strokeStyle = isLight ? '#CBD5E1' : '#334155';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(320, 330);
    ctx.lineTo(880, 330);
    ctx.stroke();

    ctx.fillStyle = isLight ? '#475569' : '#94A3B8';
    ctx.font = '400 20px sans-serif';
    ctx.fillText('attended and verified check-in at', 600, 390);

    ctx.fillStyle = isLight ? '#0F172A' : '#E2E8F0';
    ctx.font = '700 34px sans-serif';
    ctx.fillText(certificate.eventTitle, 600, 455);

    ctx.fillStyle = isLight ? '#64748B' : '#94A3B8';
    ctx.font = '500 20px sans-serif';
    ctx.fillText(`${formatEventDate(certificate.eventDate)}  ·  ${certificate.venue}`, 600, 505);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#64748B';
    ctx.font = '500 14px sans-serif';
    ctx.fillText('ORGANISED BY', 120, 665);
    ctx.fillStyle = isLight ? '#0F172A' : '#F1F5F9';
    ctx.font = '600 22px sans-serif';
    ctx.fillText(certificate.organiserName, 120, 698);
    if (certificate.organiserOrganization) {
      ctx.fillStyle = isLight ? '#475569' : '#94A3B8';
      ctx.font = '400 16px sans-serif';
      ctx.fillText(certificate.organiserOrganization, 120, 726);
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = '#64748B';
    ctx.font = '500 14px monospace';
    ctx.fillText('VERIFICATION ID', 1080, 665);
    ctx.fillStyle = '#6366F1';
    ctx.font = '600 20px monospace';
    ctx.fillText(certificate.certificateCode, 1080, 698);
    ctx.fillStyle = isLight ? '#475569' : '#94A3B8';
    ctx.font = '400 14px sans-serif';
    ctx.fillText(`Issued ${formatEventDate(certificate.issuedAt)}`, 1080, 726);

    const link = document.createElement('a');
    link.download = `JustEvent-Certificate-${certificate.certificateCode}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  const previewClasses =
    tpl === 'minimal'
      ? 'bg-slate-50 text-slate-900 border-slate-300'
      : tpl === 'modern'
        ? 'bg-[#0B1224] text-slate-100 border-indigo-500/50'
        : 'bg-[#070B14] text-slate-100 border-indigo-500/30';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Participation Certificate"
    >
      <div className="w-full max-w-2xl rounded-2xl border border-slate-800 bg-[#0D1322] overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800/80">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Award className="w-4 h-4 text-indigo-400" />
            <span>Participation Certificate</span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-xs font-normal text-slate-400 capitalize">{tpl} template</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close certificate"
            className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800/60 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6">
          <div className={`rounded-xl border p-8 text-center space-y-5 ${previewClasses}`}>
            <p className="text-xs font-medium tracking-wider text-indigo-500">
              JustEvent · Verified Attendance Record
            </p>
            <div className="space-y-1.5">
              <p className={`text-xs ${tpl === 'minimal' ? 'text-slate-500' : 'text-slate-400'}`}>Awarded to</p>
              <h3 className="text-3xl font-bold tracking-tight">{certificate.participantName}</h3>
            </div>
            <div className={`max-w-md mx-auto h-px ${tpl === 'minimal' ? 'bg-slate-200' : 'bg-slate-800'}`} />
            <div className="space-y-1">
              <p className={`text-xs ${tpl === 'minimal' ? 'text-slate-500' : 'text-slate-400'}`}>For attending</p>
              <p className="text-xl font-semibold">{certificate.eventTitle}</p>
              <p className={`text-xs tabular-nums ${tpl === 'minimal' ? 'text-slate-500' : 'text-slate-400'}`}>
                {formatEventDate(certificate.eventDate)} · {certificate.venue}
              </p>
            </div>

            <div
              className={`pt-6 border-t flex flex-col sm:flex-row items-center justify-between gap-4 text-left ${
                tpl === 'minimal' ? 'border-slate-200' : 'border-slate-800/80'
              }`}
            >
              <div>
                <p className="text-xs text-slate-500">Organised by</p>
                <p className="text-sm font-medium">
                  {certificate.organiserName}
                  {certificate.organiserOrganization ? ` · ${certificate.organiserOrganization}` : ''}
                </p>
              </div>
              <div className="sm:text-right">
                <p className="text-xs text-slate-500">Verification ID</p>
                <p className="text-sm font-mono text-indigo-400 tabular-nums">{certificate.certificateCode}</p>
              </div>
            </div>
          </div>
        </div>

        <div className="px-6 py-4 bg-[#090E1A] border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <Link
            to={`/verify/${certificate.certificateCode}`}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-400 hover:text-indigo-300 transition-colors"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Open Public Verification Page
          </Link>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleDownloadPng}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white border border-slate-700 hover:bg-slate-800/60 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              PNG
            </button>
            <button
              type="button"
              onClick={() => downloadCertificatePdf(certificate)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <FileText className="w-4 h-4" />
              Download PDF
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
