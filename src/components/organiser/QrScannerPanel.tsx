import React, { useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  Keyboard,
  QrCode,
  XCircle,
} from 'lucide-react';
import { ApiError, apiRequest } from '../../lib/api';
import type { CheckInResult, EventItem } from '../../types';

interface QrScannerPanelProps {
  events: EventItem[];
  selectedEventId: string;
  onSelectEvent: (id: string) => void;
  onCheckInSuccess: () => void;
}

interface ScanHistoryEntry {
  id: string;
  timestamp: string;
  result: CheckInResult;
}

export function QrScannerPanel({
  events,
  selectedEventId,
  onSelectEvent,
  onCheckInSuccess,
}: QrScannerPanelProps) {
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualInput, setManualInput] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [lastResult, setLastResult] = useState<CheckInResult | null>(null);
  const [scanHistory, setScanHistory] = useState<ScanHistoryEntry[]>([]);

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastScannedRef = useRef<{ token: string; at: number }>({ token: '', at: 0 });
  const selectedEventIdRef = useRef(selectedEventId);
  selectedEventIdRef.current = selectedEventId;

  const verifyCheckIn = async (payload: { qrToken?: string; lookup?: string }) => {
    const targetEventId = selectedEventIdRef.current;
    if (!targetEventId) return;

    setVerifying(true);
    try {
      const result = await apiRequest<CheckInResult>(`/api/organiser/events/${targetEventId}/checkin`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setLastResult(result);
      setScanHistory((prev) => [
        { id: `${Date.now()}-${Math.random()}`, timestamp: new Date().toISOString(), result },
        ...prev.slice(0, 14),
      ]);
      if (result.success) {
        onCheckInSuccess();
      }
    } catch (err) {
      if (err instanceof ApiError && err.data && typeof err.data === 'object' && 'code' in err.data) {
        const result = err.data as CheckInResult;
        setLastResult(result);
        setScanHistory((prev) => [
          { id: `${Date.now()}-${Math.random()}`, timestamp: new Date().toISOString(), result },
          ...prev.slice(0, 14),
        ]);
      } else {
        const fallback: CheckInResult = {
          success: false,
          code: 'NOT_FOUND',
          message: err instanceof ApiError ? err.message : 'Check-in verification failed.',
        };
        setLastResult(fallback);
      }
    } finally {
      setVerifying(false);
    }
  };

  const stopCamera = async () => {
    const instance = scannerRef.current;
    scannerRef.current = null;
    if (instance) {
      try {
        if (instance.isScanning) {
          await instance.stop();
        }
        instance.clear();
      } catch {
        // Ignore teardown errors
      }
    }
    setCameraActive(false);
  };

  const startCamera = async () => {
    setCameraError(null);
    if (!selectedEventId) {
      setCameraError('Select an event before activating the QR camera.');
      return;
    }

    try {
      await stopCamera();
      const scanner = new Html5Qrcode('je-qr-reader');
      scannerRef.current = scanner;
      setCameraActive(true);

      await scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        (decodedText) => {
          const now = Date.now();
          if (decodedText === lastScannedRef.current.token && now - lastScannedRef.current.at < 3500) {
            return;
          }
          lastScannedRef.current = { token: decodedText, at: now };
          void verifyCheckIn({ qrToken: decodedText });
        },
        () => {
          // Per-frame non-match ignored silently
        },
      );
    } catch (err) {
      setCameraActive(false);
      scannerRef.current = null;
      const msg = err instanceof Error ? err.message : 'Camera access unavailable.';
      setCameraError(`Unable to start camera (${msg}). Use the manual pass / email verification desk on the right.`);
    }
  };

  useEffect(() => {
    return () => {
      void stopCamera();
    };
  }, []);

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = manualInput.trim();
    if (!val) return;
    if (val.startsWith('JE-QR-')) {
      await verifyCheckIn({ qrToken: val });
    } else {
      await verifyCheckIn({ lookup: val });
    }
    setManualInput('');
  };

  const selectedEvent = events.find((e) => e.id === selectedEventId);

  if (events.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center space-y-2">
        <QrCode className="w-8 h-8 text-slate-500 mx-auto" />
        <p className="text-base font-medium text-white">Create an event to activate QR check-in</p>
        <p className="text-sm text-slate-400">Once an event is published, select it here to scan participant passes.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Event selector bar */}
      <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex-1 max-w-xl">
          <label htmlFor="scanner-event" className="block text-xs font-medium text-slate-400 mb-1.5">
            Active Check-In Event
          </label>
          <select
            id="scanner-event"
            value={selectedEventId}
            onChange={(e) => {
              onSelectEvent(e.target.value);
              setLastResult(null);
            }}
            className="w-full px-3.5 py-2.5 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
          >
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title} ({ev.checkedInCount}/{ev.confirmedCount} checked in)
              </option>
            ))}
          </select>
        </div>

        {selectedEvent && (
          <div className="flex items-center gap-6 text-right shrink-0">
            <div>
              <p className="text-xs text-slate-400">Checked In</p>
              <p className="text-xl font-display font-bold text-emerald-400 tabular-nums">
                {selectedEvent.checkedInCount} / {selectedEvent.confirmedCount}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Attendance</p>
              <p className="text-xl font-display font-bold text-white tabular-nums">
                {selectedEvent.confirmedCount > 0
                  ? Math.round((selectedEvent.checkedInCount / selectedEvent.confirmedCount) * 100)
                  : 0}
                %
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Verification Status Banner */}
      {lastResult && (
        <div
          className={`rounded-xl border p-5 flex items-start gap-4 ${
            lastResult.success
              ? 'border-emerald-500/40 bg-emerald-950/30'
              : lastResult.code === 'ALREADY_CHECKED_IN'
                ? 'border-amber-500/40 bg-amber-950/30'
                : 'border-rose-500/40 bg-rose-950/30'
          }`}
        >
          {lastResult.success ? (
            <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0 mt-0.5" />
          ) : lastResult.code === 'ALREADY_CHECKED_IN' ? (
            <AlertTriangle className="w-6 h-6 text-amber-400 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="w-6 h-6 text-rose-400 shrink-0 mt-0.5" />
          )}
          <div className="flex-1 min-w-0">
            <p className="text-base font-semibold text-white">
              {lastResult.success
                ? 'Check-In Verified'
                : lastResult.code === 'ALREADY_CHECKED_IN'
                  ? 'Duplicate Entry Rejected'
                  : lastResult.code === 'WRONG_EVENT'
                    ? 'Wrong Event Pass'
                    : lastResult.code === 'NOT_CONFIRMED'
                      ? 'Pass Not Confirmed'
                      : 'Invalid Pass'}
            </p>
            <p className="text-sm text-slate-200 mt-1">{lastResult.message}</p>
            {lastResult.registration && (
              <p className="text-xs font-mono text-slate-300 mt-2 tabular-nums">
                {lastResult.registration.participantName} · {lastResult.registration.participantEmail} ·{' '}
                {lastResult.registration.registrationCode}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Split Desk: Camera Scanner + Manual Fallback */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-display font-semibold text-white">Camera QR Scanner</h3>
              <p className="text-xs text-slate-400 mt-0.5">Point your camera at a participant&apos;s JustEvent QR pass.</p>
            </div>
            {cameraActive ? (
              <button
                type="button"
                onClick={() => void stopCamera()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-rose-300 border border-rose-500/40 hover:bg-rose-500/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <CameraOff className="w-4 h-4" />
                Stop Camera
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void startCamera()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Camera className="w-4 h-4" />
                Start Camera
              </button>
            )}
          </div>

          {cameraError && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-950/25 px-4 py-3 text-xs text-amber-200 leading-relaxed">
              {cameraError}
            </div>
          )}

          <div className="rounded-xl border border-slate-800 bg-[#070B14] min-h-[280px] flex items-center justify-center overflow-hidden relative">
            <div id="je-qr-reader" className="w-full" />
            {!cameraActive && (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-6 pointer-events-none">
                <QrCode className="w-10 h-10 text-slate-600 mb-3" />
                <p className="text-sm font-medium text-slate-300">Camera Standby</p>
                <p className="text-xs text-slate-500 mt-1 max-w-xs">
                  Click &ldquo;Start Camera&rdquo; to scan live QR codes, or use the manual verification input alongside.
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Manual Fallback Verification */}
        <div className="lg:col-span-6 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 flex flex-col justify-between gap-6">
          <div className="space-y-4">
            <div>
              <h3 className="text-base font-display font-semibold text-white flex items-center gap-2">
                <Keyboard className="w-4 h-4 text-indigo-400" />
                Manual Pass &amp; Attendee Lookup
              </h3>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                Fallback when camera scanning is unavailable. Paste a QR token (<span className="font-mono text-slate-300">JE-QR-...</span>), registration code (<span className="font-mono text-slate-300">JE-...</span>), or attendee email address.
              </p>
            </div>

            <form onSubmit={handleManualSubmit} className="space-y-3">
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="Paste QR token, pass code (JE-XXXXXX), or email..."
                className="w-full px-3.5 py-2.5 text-sm font-mono bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 placeholder:font-sans focus:outline-none focus:border-indigo-500"
              />
              <button
                type="submit"
                disabled={verifying || !manualInput.trim()}
                className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-lg transition-colors"
              >
                {verifying ? 'Verifying against Database...' : 'Verify & Check In Attendee'}
              </button>
            </form>
          </div>

          {/* Session scan feed */}
          <div className="pt-4 border-t border-slate-800/80 space-y-3">
            <p className="text-xs font-medium text-slate-400">Recent Verification Log</p>
            {scanHistory.length === 0 ? (
              <p className="text-xs text-slate-500">No scans recorded in this session yet.</p>
            ) : (
              <div className="divide-y divide-slate-800/60 max-h-48 overflow-y-auto">
                {scanHistory.map((entry) => (
                  <div key={entry.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <span
                        className={`font-medium ${
                          entry.result.success
                            ? 'text-emerald-400'
                            : entry.result.code === 'ALREADY_CHECKED_IN'
                              ? 'text-amber-400'
                              : 'text-rose-400'
                        }`}
                      >
                        {entry.result.success ? 'Verified' : entry.result.code.replace(/_/g, ' ')}
                      </span>
                      <span className="text-slate-600 mx-1.5">·</span>
                      <span className="text-slate-300 truncate">
                        {entry.result.registration?.participantName || entry.result.message}
                      </span>
                    </div>
                    <span className="font-mono text-slate-500 tabular-nums shrink-0">
                      {new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
