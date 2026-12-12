-- JustEvent Migration 002: Feature Expansion Schema & Strict RLS Policies
-- Modules: Attendee Networking, Post-Event Feedback, Personalised Schedule,
-- Lost & Found, Event Budget Tracker, Enhanced Digital Certificates

-- 1. Extend event_schedule with optional room/location
ALTER TABLE public.event_schedule
  ADD COLUMN IF NOT EXISTS location TEXT NOT NULL DEFAULT 'Main Hall';

-- 2. Extend certificates with custom template, status, issuer and revocation metadata
ALTER TABLE public.certificates
  ADD COLUMN IF NOT EXISTS template TEXT NOT NULL DEFAULT 'classic' CHECK (template IN ('classic', 'modern', 'minimal')),
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  ADD COLUMN IF NOT EXISTS issued_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revoked_reason TEXT;

-- 3. Attendee Networking Profiles (Never exposes private email/contact info)
CREATE TABLE IF NOT EXISTS public.networking_profiles (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  opted_in BOOLEAN NOT NULL DEFAULT FALSE,
  visibility TEXT NOT NULL DEFAULT 'event_attendees' CHECK (visibility IN ('event_attendees', 'all_participants', 'hidden')),
  headline TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  interests TEXT[] NOT NULL DEFAULT '{}',
  company TEXT NOT NULL DEFAULT '',
  role_title TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.networking_blocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  blocked_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

CREATE TABLE IF NOT EXISTS public.networking_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reported_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (reporter_id <> reported_id)
);

CREATE TABLE IF NOT EXISTS public.networking_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  event_id UUID REFERENCES public.events(id) ON DELETE SET NULL,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (requester_id, recipient_id),
  CHECK (requester_id <> recipient_id)
);

-- 4. Post-Event Feedback
CREATE TABLE IF NOT EXISTS public.event_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  participant_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  content_rating INTEGER NOT NULL CHECK (content_rating BETWEEN 1 AND 5),
  organisation_rating INTEGER NOT NULL CHECK (organisation_rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  would_recommend BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, participant_id)
);

-- 5. Personalised Schedule Bookmarks
CREATE TABLE IF NOT EXISTS public.schedule_bookmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  schedule_id UUID NOT NULL REFERENCES public.event_schedule(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  reminder_minutes INTEGER NOT NULL DEFAULT 15 CHECK (reminder_minutes IN (0, 5, 15, 30, 60)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, schedule_id)
);

-- 6. Lost & Found Reports
CREATE TABLE IF NOT EXISTS public.lost_found_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  reporter_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  report_type TEXT NOT NULL CHECK (report_type IN ('lost', 'found')),
  item_name TEXT NOT NULL,
  description TEXT NOT NULL,
  location_hint TEXT NOT NULL DEFAULT '',
  photo_url TEXT,
  contact_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'matched', 'returned', 'rejected')),
  moderation_note TEXT NOT NULL DEFAULT '',
  moderated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Event Budget Tracker (Strictly Organiser-Only)
CREATE TABLE IF NOT EXISTS public.event_budgets (
  event_id UUID PRIMARY KEY REFERENCES public.events(id) ON DELETE CASCADE,
  planned_budget NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (planned_budget >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  notes TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.event_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  expense_date DATE NOT NULL,
  vendor TEXT NOT NULL DEFAULT '',
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_networking_profiles_optin ON public.networking_profiles (opted_in, visibility);
CREATE INDEX IF NOT EXISTS idx_networking_blocks_pair ON public.networking_blocks (blocker_id, blocked_id);
CREATE INDEX IF NOT EXISTS idx_networking_connections_users ON public.networking_connections (requester_id, recipient_id);
CREATE INDEX IF NOT EXISTS idx_event_feedback_event ON public.event_feedback (event_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_schedule_bookmarks_user ON public.schedule_bookmarks (user_id, event_id);
CREATE INDEX IF NOT EXISTS idx_lost_found_event_status ON public.lost_found_items (event_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_event_expenses_event_date ON public.event_expenses (event_id, expense_date DESC);
CREATE INDEX IF NOT EXISTS idx_certificates_code_status ON public.certificates (certificate_code, status);

-- Enable Row Level Security
ALTER TABLE public.networking_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.networking_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.networking_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.networking_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedule_bookmarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lost_found_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_expenses ENABLE ROW LEVEL SECURITY;

-- Networking RLS Policies
CREATE POLICY "Users manage own networking profile" ON public.networking_profiles
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Opted-in networking discovery excludes blocked users" ON public.networking_profiles
  FOR SELECT USING (
    opted_in = TRUE
    AND visibility <> 'hidden'
    AND NOT EXISTS (
      SELECT 1 FROM public.networking_blocks b
      WHERE (b.blocker_id = auth.uid() AND b.blocked_id = networking_profiles.user_id)
         OR (b.blocker_id = networking_profiles.user_id AND b.blocked_id = auth.uid())
    )
    AND (
      visibility = 'all_participants'
      OR EXISTS (
        SELECT 1 FROM public.registrations r1
        JOIN public.registrations r2 ON r1.event_id = r2.event_id
        WHERE r1.participant_id = auth.uid()
          AND r2.participant_id = networking_profiles.user_id
          AND r1.status IN ('confirmed', 'waitlisted')
          AND r2.status IN ('confirmed', 'waitlisted')
      )
    )
  );

CREATE POLICY "Users manage own blocks" ON public.networking_blocks
  FOR ALL USING (auth.uid() = blocker_id) WITH CHECK (auth.uid() = blocker_id);

CREATE POLICY "Users submit own reports" ON public.networking_reports
  FOR INSERT WITH CHECK (auth.uid() = reporter_id);

CREATE POLICY "Users manage own connections" ON public.networking_connections
  FOR ALL USING (auth.uid() = requester_id OR auth.uid() = recipient_id);

-- Feedback RLS Policies
CREATE POLICY "Confirmed participants submit own feedback" ON public.event_feedback
  FOR INSERT WITH CHECK (
    auth.uid() = participant_id
    AND EXISTS (
      SELECT 1 FROM public.registrations r
      WHERE r.event_id = event_feedback.event_id
        AND r.participant_id = auth.uid()
        AND r.status = 'confirmed'
    )
  );

CREATE POLICY "Participants view own feedback; organisers view own event feedback" ON public.event_feedback
  FOR SELECT USING (
    auth.uid() = participant_id
    OR EXISTS (
      SELECT 1 FROM public.events e WHERE e.id = event_feedback.event_id AND e.organiser_id = auth.uid()
    )
  );

-- Schedule Bookmarks RLS Policies
CREATE POLICY "Users manage own schedule bookmarks" ON public.schedule_bookmarks
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Lost & Found RLS Policies
CREATE POLICY "Authenticated users submit lost/found reports" ON public.lost_found_items
  FOR INSERT WITH CHECK (auth.uid() = reporter_id);

CREATE POLICY "Participants see approved/returned or own reports; organisers see all for own events" ON public.lost_found_items
  FOR SELECT USING (
    status IN ('approved', 'matched', 'returned')
    OR reporter_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.events e WHERE e.id = lost_found_items.event_id AND e.organiser_id = auth.uid()
    )
  );

CREATE POLICY "Only event organiser can moderate lost & found items" ON public.lost_found_items
  FOR UPDATE USING (
    public.is_organiser()
    AND EXISTS (
      SELECT 1 FROM public.events e WHERE e.id = lost_found_items.event_id AND e.organiser_id = auth.uid()
    )
  );

-- Budget Tracker RLS Policies (Strictly Authorised Organiser Only)
CREATE POLICY "Only owning organiser accesses event budget" ON public.event_budgets
  FOR ALL USING (
    public.is_organiser()
    AND EXISTS (
      SELECT 1 FROM public.events e WHERE e.id = event_budgets.event_id AND e.organiser_id = auth.uid()
    )
  );

CREATE POLICY "Only owning organiser accesses event expenses" ON public.event_expenses
  FOR ALL USING (
    public.is_organiser()
    AND EXISTS (
      SELECT 1 FROM public.events e WHERE e.id = event_expenses.event_id AND e.organiser_id = auth.uid()
    )
  );

-- Certificates Strict Organiser Issuance / Revocation Policies
CREATE POLICY "Only owning organiser can issue certificates" ON public.certificates
  FOR INSERT WITH CHECK (
    public.is_organiser()
    AND EXISTS (
      SELECT 1 FROM public.events e WHERE e.id = certificates.event_id AND e.organiser_id = auth.uid()
    )
    AND EXISTS (
      SELECT 1 FROM public.registrations r
      WHERE r.id = certificates.registration_id
        AND r.event_id = certificates.event_id
        AND r.status = 'confirmed'
        AND r.checked_in = TRUE
    )
  );

CREATE POLICY "Only owning organiser can update/revoke certificates" ON public.certificates
  FOR UPDATE USING (
    public.is_organiser()
    AND EXISTS (
      SELECT 1 FROM public.events e WHERE e.id = certificates.event_id AND e.organiser_id = auth.uid()
    )
  );

-- Public verification RPC returning non-sensitive fields only
CREATE OR REPLACE FUNCTION public.verify_certificate(p_code TEXT)
RETURNS TABLE (
  certificate_code TEXT,
  status TEXT,
  template TEXT,
  participant_name TEXT,
  event_title TEXT,
  event_date TIMESTAMPTZ,
  venue TEXT,
  organiser_name TEXT,
  organiser_organization TEXT,
  issued_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revoked_reason TEXT
)
LANGUAGE SQL SECURITY DEFINER STABLE AS $$
  SELECT
    c.certificate_code, c.status, c.template,
    part.full_name, e.title, e.event_date, e.venue,
    org.full_name, org.organization, c.issued_at, c.revoked_at, c.revoked_reason
  FROM public.certificates c
  JOIN public.events e ON e.id = c.event_id
  JOIN public.profiles part ON part.id = c.participant_id
  JOIN public.profiles org ON org.id = e.organiser_id
  WHERE UPPER(c.certificate_code) = UPPER(p_code)
  LIMIT 1;
$$;
