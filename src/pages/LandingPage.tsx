import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Calendar, MapPin, QrCode, ShieldCheck, BarChart3, Users } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest, formatEventDate, formatEventFee, getEventPhase } from '../lib/api';
import { EventImage } from '../components/EventImage';
import type { EventItem } from '../types';

export function LandingPage() {
  const { user } = useAuth();
  const [events, setEvents] = useState<EventItem[]>([]);
  const [totalEventCount, setTotalEventCount] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<{ events: EventItem[] }>('/api/events/public')
      .then((res) => {
        setTotalEventCount(res.events.length);
        setEvents(res.events.slice(0, 6));
      })
      .catch(() => setEvents([]))
      .finally(() => setLoading(false));
  }, []);

  const dashboardPath = user ? (user.role === 'organiser' ? '/organiser' : '/participant') : '/auth';

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-[#070B14]/90 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <Link
            to="/"
            className="text-xl font-display font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            JustEvent
          </Link>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-400">
            <a href="#discover" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Discover
            </a>
            <a href="#capabilities" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Capabilities
            </a>
            <a href="#qr-pass" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              QR Pass
            </a>
            <a href="#organisers" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Organisers
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <Link
              to={dashboardPath}
              className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {user ? 'Open Dashboard' : 'Get Started'}
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="max-w-7xl mx-auto px-6 pt-14 pb-20 lg:pt-20 lg:pb-24">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
            <p className="text-sm font-medium text-indigo-400">Every Event. One Platform.</p>
            <h1
              className="font-display font-bold text-white tracking-tight headline-balance leading-[1.08]"
              style={{ fontSize: 'clamp(2.35rem, 4.2vw, 3.75rem)' }}
            >
              Run events with verified QR check-in and live attendance control.
            </h1>
            <p className="text-base text-slate-400 leading-relaxed max-w-xl">
              JustEvent connects participants and organisers in a single system—from transactional seat reservations and automated waitlist promotion to encrypted QR passes and real-time analytics.
            </p>
            <div className="pt-2 flex flex-wrap items-center gap-6">
              <Link
                to={user ? dashboardPath : '/auth?mode=register'}
                className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {user ? 'Go to Workspace' : 'Create Free Account'}
                <ArrowRight className="w-4 h-4" />
              </Link>
              <Link
                to="/auth?mode=register&role=organiser"
                className="text-sm font-medium text-slate-300 hover:text-white underline-offset-4 hover:underline transition-colors whitespace-nowrap shrink-0"
              >
                Host an Event as Organiser
              </Link>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="relative h-full min-h-[320px] lg:min-h-[440px] rounded-2xl overflow-hidden border border-slate-800/90">
              <EventImage
                src="/src/assets/images/hero_event_stage_1797058809328.jpg"
                alt="Modern technology conference stage illuminated in deep midnight blue"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#070B14]/85 via-[#070B14]/20 to-transparent" />
              <div className="absolute bottom-5 left-5 right-5 flex items-end justify-between gap-4">
                <div>
                  <p className="text-xs font-medium text-indigo-300">Unified Operations</p>
                  <p className="text-sm font-medium text-slate-100 mt-0.5">
                    Server-verified check-in · Zero duplicate entries
                  </p>
                </div>
                <span className="text-xs font-mono text-slate-300 tabular-nums shrink-0">
                  {totalEventCount} Live Events
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Full-width Operational Strip */}
        <div className="mt-14 pt-8 border-t border-slate-800/80 grid grid-cols-2 lg:grid-cols-4 gap-8">
          <div>
            <p className="text-2xl font-display font-bold text-white tabular-nums">100%</p>
            <p className="text-xs text-slate-400 mt-1">Server-validated QR entry tokens</p>
          </div>
          <div>
            <p className="text-2xl font-display font-bold text-white tabular-nums">FIFO</p>
            <p className="text-xs text-slate-400 mt-1">Automated waitlist promotion on cancel</p>
          </div>
          <div>
            <p className="text-2xl font-display font-bold text-white tabular-nums">2 Roles</p>
            <p className="text-xs text-slate-400 mt-1">Strict participant &amp; organiser boundaries</p>
          </div>
          <div>
            <p className="text-2xl font-display font-bold text-white tabular-nums">Live</p>
            <p className="text-xs text-slate-400 mt-1">Real-time database attendance analytics</p>
          </div>
        </div>
      </section>

      {/* Live Discoverable Events Section */}
      <section id="discover" className="border-t border-slate-800/80 bg-[#0A101D]">
        <div className="max-w-7xl mx-auto px-6 py-20">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
            <div>
              <h2 className="text-2xl sm:text-3xl font-display font-bold text-white tracking-tight">
                Upcoming Published Events
              </h2>
              <p className="text-sm text-slate-400 mt-2">
                Browse live events from the database, inspect schedules, and reserve your digital pass.
              </p>
            </div>
            <Link
              to={user?.role === 'participant' ? '/participant' : '/auth?mode=register'}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-indigo-400 hover:text-indigo-300 transition-colors whitespace-nowrap shrink-0"
            >
              Browse Full Catalog
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>

          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-80 rounded-xl border border-slate-800/80 bg-[#0D1322] animate-pulse" />
              ))}
            </div>
          ) : events.length === 0 ? (
            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-12 text-center">
              <p className="text-slate-300 font-medium">No published events yet.</p>
              <p className="text-sm text-slate-500 mt-1">Register as an organiser to create and publish the first event.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {events.map((ev) => {
                const phase = getEventPhase(ev);
                return (
                  <Link
                    key={ev.id}
                    to={`/events/${ev.id}`}
                    className="group rounded-xl border border-slate-800/80 bg-[#0D1322] hover:border-slate-700 overflow-hidden transition-colors flex flex-col"
                  >
                    <div className="aspect-[16/9] overflow-hidden bg-[#111827]">
                      <EventImage
                        src={ev.imageUrl}
                        alt={ev.title}
                        className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                      />
                    </div>
                    <div className="p-6 flex-1 flex flex-col justify-between gap-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                          <span className="text-indigo-400 font-medium">{ev.category}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{formatEventDate(ev.eventDate)}</span>
                          <span aria-hidden="true">·</span>
                          <span className={phase === 'ongoing' ? 'text-emerald-400 font-medium' : 'capitalize'}>
                            {phase === 'ongoing' ? 'Live Now' : formatEventFee(ev.entryFee, ev.currency)}
                          </span>
                          {ev.isDemo && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-500">Demo</span>
                            </>
                          )}
                        </div>
                        <h3 className="text-lg font-display font-semibold text-white mt-2 group-hover:text-indigo-300 transition-colors">
                          {ev.title}
                        </h3>
                        <p className="text-sm text-slate-400 mt-2 line-clamp-2 leading-relaxed">{ev.description}</p>
                      </div>

                      <div className="pt-4 border-t border-slate-800/80 flex items-center justify-between gap-4 text-xs text-slate-400">
                        <span className="flex items-center gap-1.5 truncate">
                          <MapPin className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          <span className="truncate">{ev.venue}</span>
                        </span>
                        <span className="font-mono tabular-nums text-slate-300 shrink-0">
                          {ev.availableSeats > 0 ? `${ev.availableSeats} open` : 'Waitlist'}
                        </span>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Capabilities Section — Asymmetric Bento & Editorial Numbering */}
      <section id="capabilities" className="border-t border-slate-800/80 max-w-7xl mx-auto px-6 py-20">
        <div className="max-w-2xl mb-12">
          <h2 className="text-2xl sm:text-3xl font-display font-bold text-white tracking-tight">
            Built for transactional reliability from registration to door scan
          </h2>
          <p className="text-sm text-slate-400 mt-2 leading-relaxed">
            Every constraint is enforced at the database layer—never left to fragile client-side checks.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div id="qr-pass" className="lg:col-span-7 rounded-xl border border-slate-800/80 bg-[#0D1322] p-8 space-y-4">
            <QrCode className="w-6 h-6 text-indigo-400" />
            <h3 className="text-xl font-display font-semibold text-white">01. Smart QR Entry Passes</h3>
            <p className="text-sm text-slate-400 leading-relaxed">
              Each confirmed registration receives a cryptographically random, non-guessable QR token and downloadable pass card. At the door, the organiser scanner validates event membership, seat status, and prior check-in state directly against the database—rejecting duplicates and mismatched events instantly.
            </p>
          </div>

          <div className="lg:col-span-5 rounded-xl border border-slate-800/80 bg-[#0D1322] p-8 space-y-4">
            <Users className="w-6 h-6 text-indigo-400" />
            <h3 className="text-xl font-display font-semibold text-white">02. Automated Waiting List</h3>
            <p className="text-sm text-slate-400 leading-relaxed">
              When capacity hits 100%, new registrants join an ordered FIFO queue. If a confirmed attendee cancels, the next eligible participant is atomically promoted, issued a QR pass, and notified in-app.
            </p>
          </div>

          <div className="lg:col-span-5 rounded-xl border border-slate-800/80 bg-[#0D1322] p-8 space-y-4">
            <BarChart3 className="w-6 h-6 text-indigo-400" />
            <h3 className="text-xl font-display font-semibold text-white">03. Live Attendance Analytics</h3>
            <p className="text-sm text-slate-400 leading-relaxed">
              Track registration velocity, seat utilization, real-time check-in rates, and data-backed Event Health Scores across all events or drill down into individual sessions.
            </p>
          </div>

          <div id="organisers" className="lg:col-span-7 rounded-xl border border-slate-800/80 bg-[#0D1322] p-8 space-y-4">
            <ShieldCheck className="w-6 h-6 text-indigo-400" />
            <h3 className="text-xl font-display font-semibold text-white">04. Role-Isolated Organiser Studio</h3>
            <p className="text-sm text-slate-400 leading-relaxed">
              Organisers draft, edit, schedule, and publish events, broadcast targeted announcements, scan passes via camera or manual lookup, and automatically issue verified participation certificates to checked-in attendees. Participants remain strictly isolated from organiser controls on the server.
            </p>
          </div>
        </div>
      </section>

      {/* Conversion Band */}
      <section className="border-t border-slate-800/80 bg-[#0A101D]">
        <div className="max-w-7xl mx-auto px-6 py-16 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div>
            <h2 className="text-2xl font-display font-bold text-white">Ready to run your next event?</h2>
            <p className="text-sm text-slate-400 mt-1">
              Register as a participant to reserve passes or sign up as an organiser to publish and scan live.
            </p>
          </div>
          <div className="flex items-center gap-4 shrink-0">
            <Link
              to="/auth?mode=login"
              className="px-4 py-2.5 text-sm font-medium text-slate-300 hover:text-white border border-slate-700 rounded-lg hover:bg-slate-800/60 transition-colors whitespace-nowrap shrink-0"
            >
              Sign In
            </Link>
            <Link
              to="/auth?mode=register"
              className="px-5 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Get Started
            </Link>
          </div>
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-800/80 py-8">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex items-center gap-3">
            <span className="font-display font-semibold text-slate-300 text-sm">JustEvent</span>
            <span aria-hidden="true">·</span>
            <span>Every Event. One Platform.</span>
          </div>
          <div className="flex items-center gap-6">
            <a href="#discover" className="hover:text-slate-300 transition-colors">
              Discover
            </a>
            <Link to="/verify" className="hover:text-slate-300 transition-colors">
              Verify Certificate
            </Link>
            <Link to="/auth?mode=login" className="hover:text-slate-300 transition-colors">
              Sign In
            </Link>
            <Link to="/auth?mode=register&role=organiser" className="hover:text-slate-300 transition-colors">
              Organiser Studio
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
