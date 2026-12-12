# JustEvent — Unified Full-Stack Event Management Platform

**Tagline:** *Every Event. One Platform.*

JustEvent connects event participants and event organisers in a single, role-isolated full-stack web application—covering event discovery, transactional registration, FIFO automated waitlist promotion, server-validated QR entry passes, real-time analytics, attendance forecasting, attendee networking, post-event impact reporting, personalised schedules, lost & found moderation, budget tracking, and publicly verifiable digital PDF certificates.

---

## Core & Expanded Capabilities

### Participant Portal (`/participant`)
1. **Event Discovery & Search**: Filter published events by category, venue, or keywords with live seat availability.
2. **Transactional Registrations & Smart QR Passes**: Reserve confirmed seats or join an automated FIFO waitlist when capacity is full. Download high-resolution QR passes with cryptographically random tokens.
3. **Personalised Event Schedule**: Bookmark individual sessions from any event timeline, receive overlap warnings when sessions conflict, configure reminder intervals, enable browser alerts, or export `.ics` calendar alarms.
4. **Attendee Networking**: Opt-in interest-based directory with granular visibility (`event_attendees`, `all_participants`, or `hidden`), connection requests, bidirectional blocking, and safety reporting. Private emails are never exposed.
5. **Post-Event Feedback**: Submit multi-dimensional ratings (overall, content, logistics), recommendation signals, and written feedback after checking in or once an event concludes.
6. **Lost & Found Desk**: Report lost or found items with descriptions, location hints, optional photos, and private organiser-only contact notes.
7. **Announcements & Digital Certificates**: Read real-time organiser broadcasts and download verified PDF/PNG participation certificates with public verification links.

### Organiser Studio (`/organiser`)
1. **Event & Schedule Management**: Draft, edit, publish, complete, or cancel events with chronological schedules and room/stage locations.
2. **Participants & Automated Waitlist**: Search/filter rosters, monitor FIFO waitlist promotions, and perform quick check-ins.
3. **Smart QR Check-In Desk**: Camera (`html5-qrcode`) and manual pass validation with atomic duplicate rejection and wrong-event checks.
4. **Live Analytics & Event Health Score**: Real-time Recharts dashboards tracking registration velocity, attendance rate, and weighted Event Health Scores.
5. **No-Show Prediction & Forecast**: Estimates expected attendance and no-shows using organiser historical check-in data blended with live signals—or a transparent rule-based baseline when history is limited—complete with confidence level, factor breakdown, and explicit non-guarantee disclaimer.
6. **Post-Event Impact & Satisfaction Reports**: Attendance conversion, engagement signals, rating distribution chart, attendee comments, and one-click PDF summary export.
7. **Event Budget & Expense Tracker**: Strictly organiser-only planned budget, multi-currency ledger, category-wise spend chart, remaining balance calculation, and CSV/PDF exports.
8. **Lost & Found Moderation**: Review pending reports with private reporter contact notes (never exposed publicly), approve, match, reject, or mark items returned with automatic reporter notifications.
9. **Digital Certificate Governance**: Choose custom certificate templates (`classic`, `modern`, `minimal`), issue certificates only to verified checked-in attendees, or revoke credentials immediately.

### Public Credential Verification (`/verify` & `/verify/:code`)
- Anyone can verify a certificate's unique ID (`JE-CERT-XXXXXXXX`) to confirm whether it is **Active**, **Revoked** (with revocation timestamp and reason), or **Not Found**—without exposing private participant contact data.

---

## Architecture & Tech Stack

- **Frontend**: React 19, Vite, TypeScript, Tailwind CSS v4, React Router, Lucide Icons, Recharts, `qrcode`, `html5-qrcode`, `jspdf`
- **Backend**: Express (`server.ts` + `src/server/expansionRoutes.ts`) with persistent SQLite (`node:sqlite` at `data/justevent.db`) and full PostgreSQL + Row Level Security migrations in `supabase/`
- **Authentication & Session Security**: `scrypt` password hashing, SHA-256 hashed session tokens, `HttpOnly; Secure; SameSite=None` cookies paired with `X-Requested-With` CSRF protection, and server-side RBAC + resource ownership checks on every protected route.

---

## Database Schema & Migrations

### SQLite (Active Runtime)
Schema initialization and non-destructive column migrations run automatically on server boot via `src/server/db.ts`.

### Supabase PostgreSQL Migrations
1. Base platform tables & RLS policies: `supabase/schema.sql`
2. Feature expansion tables, indexes, strict RLS policies, and `verify_certificate` RPC: `supabase/migrations/002_feature_expansion.sql`

New tables introduced in migration `002_feature_expansion.sql`:
- `networking_profiles`, `networking_blocks`, `networking_reports`, `networking_connections`
- `event_feedback`
- `schedule_bookmarks`
- `lost_found_items`
- `event_budgets`, `event_expenses`
- Column additions: `event_schedule.location`, `certificates.{template, status, issued_by, revoked_at, revoked_reason}`

---

## Running Locally & Testing

```bash
# Install dependencies
npm install

# Start full-stack dev server (port 3000)
npm run dev

# Build and type-check
npm run build
npm run lint

# Run automated end-to-end & security test suite (while server is running on port 3000)
node tests/expansion.test.mjs
```
