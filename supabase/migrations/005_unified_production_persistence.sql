-- ============================================================================
-- JustEvent Migration 005: Unified Production Persistence, Strict RLS & Atomic RPCs
--
-- Fully idempotent & safe to run directly after supabase/schema.sql (and
-- compatible whether or not migrations 002, 003, or 004 were already applied).
-- Eliminates all ephemeral SQLite dependencies on Vercel serverless deployments.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. Core Schema Enhancements & Role Grants
-- ============================================================================

GRANT USAGE ON SCHEMA public TO anon, authenticated;

-- Profiles metadata columns & auto-provisioning trigger
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS bio TEXT NOT NULL DEFAULT '';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS interests JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_url TEXT;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated;

DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;
CREATE POLICY "Users can view own profile" ON public.profiles
  FOR SELECT USING (auth.uid() = id);

DROP POLICY IF EXISTS "Users can insert own profile" ON public.profiles;
CREATE POLICY "Users can insert own profile" ON public.profiles
  FOR INSERT WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile" ON public.profiles
  FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

-- Helper: verify organiser role safely (checks public.profiles and falls back to JWT metadata)
CREATE OR REPLACE FUNCTION public.is_organiser()
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'organiser'
  ) OR (
    COALESCE(auth.jwt() -> 'user_metadata' ->> 'role', '') = 'organiser'
  );
$$;

REVOKE ALL ON FUNCTION public.is_organiser() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_organiser() TO anon, authenticated;

-- Trigger: reliably create public.profiles whenever a Supabase Auth user signs up
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email TEXT;
  v_name TEXT;
  v_role TEXT;
  v_org TEXT;
BEGIN
  v_email := LOWER(TRIM(COALESCE(NEW.email, '')));
  v_name := NULLIF(TRIM(COALESCE(NEW.raw_user_meta_data ->> 'full_name', '')), '');
  IF v_name IS NULL THEN
    v_name := COALESCE(SPLIT_PART(v_email, '@', 1), 'JustEvent Member');
  END IF;

  v_role := CASE
    WHEN NEW.raw_user_meta_data ->> 'role' = 'organiser' THEN 'organiser'
    ELSE 'participant'
  END;

  v_org := CASE
    WHEN v_role = 'organiser' THEN NULLIF(TRIM(COALESCE(NEW.raw_user_meta_data ->> 'organization', '')), '')
    ELSE NULL
  END;

  INSERT INTO public.profiles (id, email, full_name, role, organization)
  VALUES (NEW.id, v_email, v_name, v_role, v_org)
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = COALESCE(NULLIF(public.profiles.full_name, ''), EXCLUDED.full_name),
    organization = COALESCE(public.profiles.organization, EXCLUDED.organization);

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- Backfill any existing auth.users rows missing a public.profiles row
INSERT INTO public.profiles (id, email, full_name, role, organization)
SELECT
  u.id,
  LOWER(TRIM(COALESCE(u.email, ''))),
  COALESCE(
    NULLIF(TRIM(COALESCE(u.raw_user_meta_data ->> 'full_name', '')), ''),
    SPLIT_PART(LOWER(TRIM(COALESCE(u.email, ''))), '@', 1),
    'JustEvent Member'
  ),
  CASE WHEN u.raw_user_meta_data ->> 'role' = 'organiser' THEN 'organiser' ELSE 'participant' END,
  CASE
    WHEN u.raw_user_meta_data ->> 'role' = 'organiser'
      THEN NULLIF(TRIM(COALESCE(u.raw_user_meta_data ->> 'organization', '')), '')
    ELSE NULL
  END
FROM auth.users u
WHERE u.email IS NOT NULL
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 2. Events & Schedules (Public Discovery + Organiser CRUD with Strict RLS)
-- ============================================================================

ALTER TABLE public.events ADD COLUMN IF NOT EXISTS end_date TIMESTAMPTZ;
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS event_mode TEXT NOT NULL DEFAULT 'offline';
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS entry_fee NUMERIC(10, 2) NOT NULL DEFAULT 0;
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR';
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS organiser_name TEXT NOT NULL DEFAULT 'Event Organiser';
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS organiser_organization TEXT;

ALTER TABLE public.event_schedule ADD COLUMN IF NOT EXISTS location TEXT NOT NULL DEFAULT 'Main Hall';

ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_schedule ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON public.events, public.event_schedule TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.events, public.event_schedule TO authenticated;

DROP POLICY IF EXISTS "Published events are viewable by everyone" ON public.events;
CREATE POLICY "Published events are viewable by everyone" ON public.events
  FOR SELECT USING (status IN ('published', 'completed') OR organiser_id = auth.uid());

DROP POLICY IF EXISTS "Organisers can create own events" ON public.events;
CREATE POLICY "Organisers can create own events" ON public.events
  FOR INSERT WITH CHECK (public.is_organiser() AND organiser_id = auth.uid());

DROP POLICY IF EXISTS "Organisers can update own events" ON public.events;
CREATE POLICY "Organisers can update own events" ON public.events
  FOR UPDATE USING (public.is_organiser() AND organiser_id = auth.uid())
  WITH CHECK (public.is_organiser() AND organiser_id = auth.uid());

DROP POLICY IF EXISTS "Organisers can delete own draft events" ON public.events;
CREATE POLICY "Organisers can delete own draft events" ON public.events
  FOR DELETE USING (public.is_organiser() AND organiser_id = auth.uid() AND status = 'draft');

DROP POLICY IF EXISTS "Schedule readable if event is visible" ON public.event_schedule;
CREATE POLICY "Schedule readable if event is visible" ON public.event_schedule
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = event_schedule.event_id
        AND (e.status IN ('published', 'completed') OR e.organiser_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "Organisers manage own event schedule" ON public.event_schedule;
CREATE POLICY "Organisers manage own event schedule" ON public.event_schedule
  FOR ALL USING (
    public.is_organiser() AND EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = event_schedule.event_id AND e.organiser_id = auth.uid()
    )
  )
  WITH CHECK (
    public.is_organiser() AND EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = event_schedule.event_id AND e.organiser_id = auth.uid()
    )
  );

-- ============================================================================
-- 3. Permanent Registrations (Source of Truth + Duplicate Prevention + Atomic RPCs)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.persistent_registrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL,
  organiser_id TEXT NOT NULL DEFAULT '',
  participant_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  participant_name TEXT NOT NULL DEFAULT '',
  participant_email TEXT NOT NULL DEFAULT '',
  registration_code TEXT NOT NULL UNIQUE,
  qr_token TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('confirmed', 'waitlisted', 'cancelled')),
  waitlist_position INTEGER,
  checked_in BOOLEAN NOT NULL DEFAULT FALSE,
  checked_in_at TIMESTAMPTZ,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_persistent_registrations_event_participant UNIQUE (event_id, participant_id)
);

CREATE INDEX IF NOT EXISTS idx_preg_participant ON public.persistent_registrations (participant_id, registered_at DESC);
CREATE INDEX IF NOT EXISTS idx_preg_event_status ON public.persistent_registrations (event_id, status);
CREATE INDEX IF NOT EXISTS idx_preg_organiser ON public.persistent_registrations (organiser_id);
CREATE INDEX IF NOT EXISTS idx_preg_qr_token ON public.persistent_registrations (qr_token);

ALTER TABLE public.persistent_registrations ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON public.persistent_registrations TO authenticated;

DROP POLICY IF EXISTS "Participants read own persistent registrations" ON public.persistent_registrations;
CREATE POLICY "Participants read own persistent registrations" ON public.persistent_registrations
  FOR SELECT USING (
    participant_id = auth.uid()
    OR organiser_id = auth.uid()::text
  );

DROP POLICY IF EXISTS "Participants insert own persistent registrations" ON public.persistent_registrations;
CREATE POLICY "Participants insert own persistent registrations" ON public.persistent_registrations
  FOR INSERT WITH CHECK (participant_id = auth.uid());

DROP POLICY IF EXISTS "Participants or event organisers update persistent registrations" ON public.persistent_registrations;
CREATE POLICY "Participants or event organisers update persistent registrations" ON public.persistent_registrations
  FOR UPDATE USING (
    participant_id = auth.uid()
    OR organiser_id = auth.uid()::text
  )
  WITH CHECK (
    participant_id = auth.uid()
    OR organiser_id = auth.uid()::text
  );

-- ============================================================================
-- 4. Persistent Certificates (Issued on Check-In or Organiser Action + Public Verification)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.persistent_certificates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id UUID NOT NULL UNIQUE REFERENCES public.persistent_registrations(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  organiser_id TEXT NOT NULL DEFAULT '',
  participant_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  participant_name TEXT NOT NULL DEFAULT '',
  event_title TEXT NOT NULL DEFAULT '',
  event_date TIMESTAMPTZ,
  venue TEXT NOT NULL DEFAULT '',
  organiser_name TEXT NOT NULL DEFAULT '',
  organiser_organization TEXT,
  certificate_code TEXT NOT NULL UNIQUE,
  template TEXT NOT NULL DEFAULT 'classic' CHECK (template IN ('classic', 'modern', 'minimal')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  issued_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  revoked_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_pcert_participant ON public.persistent_certificates (participant_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_pcert_event ON public.persistent_certificates (event_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_pcert_code ON public.persistent_certificates (certificate_code);

ALTER TABLE public.persistent_certificates ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON public.persistent_certificates TO authenticated;

DROP POLICY IF EXISTS "Participants or owning organisers read persistent certificates" ON public.persistent_certificates;
CREATE POLICY "Participants or owning organisers read persistent certificates" ON public.persistent_certificates
  FOR SELECT USING (
    participant_id = auth.uid()
    OR organiser_id = auth.uid()::text
  );

DROP POLICY IF EXISTS "Owning organisers issue persistent certificates" ON public.persistent_certificates;
CREATE POLICY "Owning organisers issue persistent certificates" ON public.persistent_certificates
  FOR INSERT WITH CHECK (
    public.is_organiser()
    AND organiser_id = auth.uid()::text
  );

DROP POLICY IF EXISTS "Owning organisers update persistent certificates" ON public.persistent_certificates;
CREATE POLICY "Owning organisers update persistent certificates" ON public.persistent_certificates
  FOR UPDATE USING (
    public.is_organiser()
    AND organiser_id = auth.uid()::text
  )
  WITH CHECK (
    public.is_organiser()
    AND organiser_id = auth.uid()::text
  );

-- ============================================================================
-- 5. Persistent Announcements & Notifications
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.persistent_announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL,
  event_title TEXT NOT NULL DEFAULT '',
  organiser_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  organiser_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'info' CHECK (priority IN ('info', 'update', 'urgent')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pann_event ON public.persistent_announcements (event_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pann_organiser ON public.persistent_announcements (organiser_id, created_at DESC);

ALTER TABLE public.persistent_announcements ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON public.persistent_announcements TO authenticated;

DROP POLICY IF EXISTS "Registered participants and organisers read persistent announcements" ON public.persistent_announcements;
CREATE POLICY "Registered participants and organisers read persistent announcements" ON public.persistent_announcements
  FOR SELECT USING (
    organiser_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.persistent_registrations r
      WHERE r.event_id = persistent_announcements.event_id
        AND r.participant_id = auth.uid()
        AND r.status IN ('confirmed', 'waitlisted')
    )
  );

DROP POLICY IF EXISTS "Organisers publish persistent announcements" ON public.persistent_announcements;
CREATE POLICY "Organisers publish persistent announcements" ON public.persistent_announcements
  FOR INSERT WITH CHECK (
    public.is_organiser()
    AND organiser_id = auth.uid()
  );

CREATE TABLE IF NOT EXISTS public.persistent_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_id TEXT,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pnotif_user ON public.persistent_notifications (user_id, is_read, created_at DESC);

ALTER TABLE public.persistent_notifications ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON public.persistent_notifications TO authenticated;

DROP POLICY IF EXISTS "Users manage own persistent notifications" ON public.persistent_notifications;
CREATE POLICY "Users manage own persistent notifications" ON public.persistent_notifications
  FOR ALL USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- ============================================================================
-- 6. Persistent Expansion Tables (Agenda, Feedback, Lost & Found, Budgets, Networking)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.persistent_schedule_bookmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  schedule_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  reminder_minutes INTEGER NOT NULL DEFAULT 15 CHECK (reminder_minutes IN (0, 5, 15, 30, 60)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, schedule_id)
);

ALTER TABLE public.persistent_schedule_bookmarks ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.persistent_schedule_bookmarks TO authenticated;

DROP POLICY IF EXISTS "Users manage own persistent schedule bookmarks" ON public.persistent_schedule_bookmarks;
CREATE POLICY "Users manage own persistent schedule bookmarks" ON public.persistent_schedule_bookmarks
  FOR ALL USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.persistent_event_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL,
  organiser_id TEXT NOT NULL DEFAULT '',
  participant_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  participant_name TEXT NOT NULL DEFAULT '',
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  content_rating INTEGER NOT NULL CHECK (content_rating BETWEEN 1 AND 5),
  organisation_rating INTEGER NOT NULL CHECK (organisation_rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  would_recommend BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, participant_id)
);

ALTER TABLE public.persistent_event_feedback ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON public.persistent_event_feedback TO authenticated;

DROP POLICY IF EXISTS "Participants read own feedback; organisers read event feedback" ON public.persistent_event_feedback;
CREATE POLICY "Participants read own feedback; organisers read event feedback" ON public.persistent_event_feedback
  FOR SELECT USING (
    participant_id = auth.uid()
    OR organiser_id = auth.uid()::text
  );

DROP POLICY IF EXISTS "Confirmed participants submit persistent feedback" ON public.persistent_event_feedback;
CREATE POLICY "Confirmed participants submit persistent feedback" ON public.persistent_event_feedback
  FOR INSERT WITH CHECK (
    participant_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.persistent_registrations r
      WHERE r.event_id = persistent_event_feedback.event_id
        AND r.participant_id = auth.uid()
        AND r.status = 'confirmed'
    )
  );

DROP POLICY IF EXISTS "Participants update own persistent feedback" ON public.persistent_event_feedback;
CREATE POLICY "Participants update own persistent feedback" ON public.persistent_event_feedback
  FOR UPDATE USING (participant_id = auth.uid())
  WITH CHECK (participant_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.persistent_lost_found_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL,
  organiser_id TEXT NOT NULL DEFAULT '',
  reporter_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reporter_name TEXT NOT NULL DEFAULT '',
  report_type TEXT NOT NULL CHECK (report_type IN ('lost', 'found')),
  item_name TEXT NOT NULL,
  description TEXT NOT NULL,
  location_hint TEXT NOT NULL DEFAULT '',
  photo_url TEXT,
  contact_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'matched', 'returned', 'rejected')),
  moderation_note TEXT NOT NULL DEFAULT '',
  moderated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.persistent_lost_found_items ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON public.persistent_lost_found_items TO authenticated;

DROP POLICY IF EXISTS "Users read visible lost found items" ON public.persistent_lost_found_items;
CREATE POLICY "Users read visible lost found items" ON public.persistent_lost_found_items
  FOR SELECT USING (
    status IN ('approved', 'matched', 'returned')
    OR reporter_id = auth.uid()
    OR organiser_id = auth.uid()::text
  );

DROP POLICY IF EXISTS "Users submit own lost found items" ON public.persistent_lost_found_items;
CREATE POLICY "Users submit own lost found items" ON public.persistent_lost_found_items
  FOR INSERT WITH CHECK (reporter_id = auth.uid());

DROP POLICY IF EXISTS "Owning organisers moderate lost found items" ON public.persistent_lost_found_items;
CREATE POLICY "Owning organisers moderate lost found items" ON public.persistent_lost_found_items
  FOR UPDATE USING (
    public.is_organiser()
    AND organiser_id = auth.uid()::text
  )
  WITH CHECK (
    public.is_organiser()
    AND organiser_id = auth.uid()::text
  );

CREATE TABLE IF NOT EXISTS public.persistent_event_budgets (
  event_id TEXT PRIMARY KEY,
  organiser_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  planned_budget NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (planned_budget >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  notes TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.persistent_event_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL,
  organiser_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  expense_date DATE NOT NULL,
  vendor TEXT NOT NULL DEFAULT '',
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.persistent_event_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.persistent_event_expenses ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.persistent_event_budgets, public.persistent_event_expenses TO authenticated;

DROP POLICY IF EXISTS "Only owning organiser accesses persistent budget" ON public.persistent_event_budgets;
CREATE POLICY "Only owning organiser accesses persistent budget" ON public.persistent_event_budgets
  FOR ALL USING (public.is_organiser() AND organiser_id = auth.uid())
  WITH CHECK (public.is_organiser() AND organiser_id = auth.uid());

DROP POLICY IF EXISTS "Only owning organiser accesses persistent expenses" ON public.persistent_event_expenses;
CREATE POLICY "Only owning organiser accesses persistent expenses" ON public.persistent_event_expenses
  FOR ALL USING (public.is_organiser() AND organiser_id = auth.uid())
  WITH CHECK (public.is_organiser() AND organiser_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.persistent_networking_profiles (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL DEFAULT '',
  opted_in BOOLEAN NOT NULL DEFAULT FALSE,
  visibility TEXT NOT NULL DEFAULT 'event_attendees' CHECK (visibility IN ('event_attendees', 'all_participants', 'hidden')),
  headline TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  interests JSONB NOT NULL DEFAULT '[]'::jsonb,
  company TEXT NOT NULL DEFAULT '',
  role_title TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.persistent_networking_blocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (blocker_id, blocked_id)
);

CREATE TABLE IF NOT EXISTS public.persistent_networking_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reported_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.persistent_networking_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  requester_name TEXT NOT NULL DEFAULT '',
  recipient_id TEXT NOT NULL,
  recipient_name TEXT NOT NULL DEFAULT '',
  event_id TEXT,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (requester_id, recipient_id)
);

ALTER TABLE public.persistent_networking_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.persistent_networking_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.persistent_networking_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.persistent_networking_connections ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.persistent_networking_profiles,
  public.persistent_networking_blocks,
  public.persistent_networking_reports,
  public.persistent_networking_connections
TO authenticated;

DROP POLICY IF EXISTS "Users manage own persistent networking profile" ON public.persistent_networking_profiles;
CREATE POLICY "Users manage own persistent networking profile" ON public.persistent_networking_profiles
  FOR ALL USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "Opted-in persistent networking discovery excludes blocked users" ON public.persistent_networking_profiles;
CREATE POLICY "Opted-in persistent networking discovery excludes blocked users" ON public.persistent_networking_profiles
  FOR SELECT USING (
    opted_in = TRUE
    AND visibility <> 'hidden'
    AND NOT EXISTS (
      SELECT 1 FROM public.persistent_networking_blocks b
      WHERE (b.blocker_id = auth.uid() AND b.blocked_id = persistent_networking_profiles.user_id::text)
         OR (b.blocker_id = persistent_networking_profiles.user_id AND b.blocked_id = auth.uid()::text)
    )
    AND (
      visibility = 'all_participants'
      OR EXISTS (
        SELECT 1 FROM public.persistent_registrations r1
        JOIN public.persistent_registrations r2 ON r1.event_id = r2.event_id
        WHERE r1.participant_id = auth.uid()
          AND r2.participant_id = persistent_networking_profiles.user_id
          AND r1.status IN ('confirmed', 'waitlisted')
          AND r2.status IN ('confirmed', 'waitlisted')
      )
    )
  );

DROP POLICY IF EXISTS "Users manage own persistent blocks" ON public.persistent_networking_blocks;
CREATE POLICY "Users manage own persistent blocks" ON public.persistent_networking_blocks
  FOR ALL USING (blocker_id = auth.uid())
  WITH CHECK (blocker_id = auth.uid());

DROP POLICY IF EXISTS "Users submit own persistent reports" ON public.persistent_networking_reports;
CREATE POLICY "Users submit own persistent reports" ON public.persistent_networking_reports
  FOR INSERT WITH CHECK (reporter_id = auth.uid());

DROP POLICY IF EXISTS "Users manage own persistent connections" ON public.persistent_networking_connections;
CREATE POLICY "Users manage own persistent connections" ON public.persistent_networking_connections
  FOR ALL USING (requester_id = auth.uid() OR recipient_id = auth.uid()::text)
  WITH CHECK (requester_id = auth.uid() OR recipient_id = auth.uid()::text);

-- ============================================================================
-- 7. Atomic Transactional RPC Functions (Zero Race Conditions, Strict Auth)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_event_registration_counts()
RETURNS TABLE (
  event_id TEXT,
  confirmed_count BIGINT,
  waitlist_count BIGINT,
  checked_in_count BIGINT
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    r.event_id,
    COUNT(*) FILTER (WHERE r.status = 'confirmed') AS confirmed_count,
    COUNT(*) FILTER (WHERE r.status = 'waitlisted') AS waitlist_count,
    COUNT(*) FILTER (WHERE r.status = 'confirmed' AND r.checked_in = TRUE) AS checked_in_count
  FROM public.persistent_registrations r
  GROUP BY r.event_id;
$$;

REVOKE ALL ON FUNCTION public.get_event_registration_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_event_registration_counts() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.register_for_event_atomic(
  p_event_id TEXT,
  p_organiser_id TEXT,
  p_capacity INTEGER,
  p_base_confirmed_count INTEGER DEFAULT 0,
  p_participant_name TEXT DEFAULT '',
  p_participant_email TEXT DEFAULT ''
)
RETURNS public.persistent_registrations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_existing public.persistent_registrations;
  v_sb_confirmed INTEGER;
  v_total_confirmed INTEGER;
  v_status TEXT;
  v_qr TEXT;
  v_code TEXT;
  v_waitlist_pos INTEGER;
  v_result public.persistent_registrations;
  v_name TEXT;
  v_email TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTHENTICATION_REQUIRED: You must be signed in to register.' USING ERRCODE = '42501';
  END IF;

  IF p_event_id IS NULL OR LENGTH(TRIM(p_event_id)) = 0 THEN
    RAISE EXCEPTION 'INVALID_EVENT: Event ID is required.' USING ERRCODE = '22023';
  END IF;

  IF p_capacity IS NULL OR p_capacity <= 0 THEN
    RAISE EXCEPTION 'INVALID_CAPACITY: Event capacity must be greater than zero.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('justevent_reg_' || p_event_id));

  SELECT * INTO v_existing
  FROM public.persistent_registrations
  WHERE event_id = p_event_id AND participant_id = v_uid
  FOR UPDATE;

  IF FOUND AND v_existing.status IN ('confirmed', 'waitlisted') THEN
    RAISE EXCEPTION 'ALREADY_REGISTERED: You are already % for this event.', v_existing.status
      USING ERRCODE = '23505';
  END IF;

  SELECT
    COALESCE(NULLIF(TRIM(p.full_name), ''), NULLIF(TRIM(p_participant_name), ''), 'JustEvent Participant'),
    COALESCE(NULLIF(TRIM(p.email), ''), LOWER(TRIM(COALESCE(p_participant_email, ''))))
  INTO v_name, v_email
  FROM public.profiles p
  WHERE p.id = v_uid;

  IF v_name IS NULL THEN
    v_name := COALESCE(NULLIF(TRIM(p_participant_name), ''), 'JustEvent Participant');
    v_email := LOWER(TRIM(COALESCE(p_participant_email, '')));
  END IF;

  SELECT COUNT(*)::INTEGER INTO v_sb_confirmed
  FROM public.persistent_registrations
  WHERE event_id = p_event_id AND status = 'confirmed';

  v_total_confirmed := GREATEST(0, COALESCE(p_base_confirmed_count, 0)) + v_sb_confirmed;

  IF v_total_confirmed < p_capacity THEN
    v_status := 'confirmed';
    v_qr := 'JE-QR-' || encode(gen_random_bytes(16), 'hex');
    v_waitlist_pos := NULL;
  ELSE
    v_status := 'waitlisted';
    v_qr := NULL;
    SELECT COALESCE(MAX(waitlist_position), 0) + 1 INTO v_waitlist_pos
    FROM public.persistent_registrations
    WHERE event_id = p_event_id AND status = 'waitlisted';
  END IF;

  IF FOUND AND v_existing.status = 'cancelled' THEN
    UPDATE public.persistent_registrations
    SET
      status = v_status,
      qr_token = v_qr,
      waitlist_position = v_waitlist_pos,
      checked_in = FALSE,
      checked_in_at = NULL,
      participant_name = v_name,
      participant_email = v_email,
      registered_at = NOW(),
      updated_at = NOW()
    WHERE id = v_existing.id
    RETURNING * INTO v_result;
  ELSE
    v_code := 'JE-' || UPPER(SUBSTRING(encode(gen_random_bytes(4), 'hex') FROM 1 FOR 6));
    INSERT INTO public.persistent_registrations (
      event_id,
      organiser_id,
      participant_id,
      participant_name,
      participant_email,
      registration_code,
      qr_token,
      status,
      waitlist_position
    )
    VALUES (
      p_event_id,
      COALESCE(p_organiser_id, ''),
      v_uid,
      v_name,
      v_email,
      v_code,
      v_qr,
      v_status,
      v_waitlist_pos
    )
    RETURNING * INTO v_result;
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.register_for_event_atomic(TEXT, TEXT, INTEGER, INTEGER, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_for_event_atomic(TEXT, TEXT, INTEGER, INTEGER, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_registration_atomic(
  p_registration_id UUID,
  p_capacity INTEGER,
  p_base_confirmed_count INTEGER DEFAULT 0,
  p_event_title TEXT DEFAULT 'Event'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_reg public.persistent_registrations;
  v_was_confirmed BOOLEAN;
  v_sb_confirmed INTEGER;
  v_next public.persistent_registrations;
  v_promoted_id UUID := NULL;
  v_new_qr TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTHENTICATION_REQUIRED: You must be signed in.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_reg
  FROM public.persistent_registrations
  WHERE id = p_registration_id AND participant_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Registration not found or does not belong to you.' USING ERRCODE = 'P0002';
  END IF;

  IF v_reg.status = 'cancelled' THEN
    RAISE EXCEPTION 'ALREADY_CANCELLED: Registration is already cancelled.' USING ERRCODE = '22023';
  END IF;

  IF v_reg.checked_in THEN
    RAISE EXCEPTION 'ALREADY_CHECKED_IN: Checked-in registrations cannot be cancelled.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('justevent_reg_' || v_reg.event_id));

  v_was_confirmed := (v_reg.status = 'confirmed');

  UPDATE public.persistent_registrations
  SET
    status = 'cancelled',
    qr_token = NULL,
    waitlist_position = NULL,
    updated_at = NOW()
  WHERE id = v_reg.id;

  IF v_was_confirmed THEN
    SELECT COUNT(*)::INTEGER INTO v_sb_confirmed
    FROM public.persistent_registrations
    WHERE event_id = v_reg.event_id AND status = 'confirmed';

    IF (GREATEST(0, COALESCE(p_base_confirmed_count, 0)) + v_sb_confirmed) < GREATEST(1, COALESCE(p_capacity, 1)) THEN
      SELECT * INTO v_next
      FROM public.persistent_registrations
      WHERE event_id = v_reg.event_id AND status = 'waitlisted'
      ORDER BY waitlist_position ASC NULLS LAST, registered_at ASC
      LIMIT 1
      FOR UPDATE;

      IF FOUND THEN
        v_new_qr := 'JE-QR-' || encode(gen_random_bytes(16), 'hex');
        UPDATE public.persistent_registrations
        SET
          status = 'confirmed',
          qr_token = v_new_qr,
          waitlist_position = NULL,
          updated_at = NOW()
        WHERE id = v_next.id;

        v_promoted_id := v_next.participant_id;

        INSERT INTO public.persistent_notifications (user_id, event_id, type, title, message)
        VALUES (
          v_next.participant_id,
          v_reg.event_id,
          'waitlist_promoted',
          'Seat Confirmed: ' || COALESCE(p_event_title, 'Event'),
          'A seat opened up and you have been automatically promoted from the waitlist. Your digital QR entry pass is now ready.'
        );
      END IF;
    END IF;
  END IF;

  WITH ordered AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY waitlist_position ASC NULLS LAST, registered_at ASC) AS new_pos
    FROM public.persistent_registrations
    WHERE event_id = v_reg.event_id AND status = 'waitlisted'
  )
  UPDATE public.persistent_registrations r
  SET waitlist_position = o.new_pos, updated_at = NOW()
  FROM ordered o
  WHERE r.id = o.id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'registration_id', v_reg.id,
    'event_id', v_reg.event_id,
    'waitlist_promoted', (v_promoted_id IS NOT NULL),
    'promoted_participant_id', v_promoted_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_registration_atomic(UUID, INTEGER, INTEGER, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_registration_atomic(UUID, INTEGER, INTEGER, TEXT) TO authenticated;

-- Organiser capacity increase waitlist promotion RPC
CREATE OR REPLACE FUNCTION public.promote_waitlist_on_capacity_increase(
  p_event_id TEXT,
  p_new_capacity INTEGER,
  p_base_confirmed_count INTEGER DEFAULT 0,
  p_event_title TEXT DEFAULT 'Event'
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_sb_confirmed INTEGER;
  v_open_slots INTEGER;
  v_promoted_count INTEGER := 0;
  v_rec RECORD;
BEGIN
  IF v_uid IS NULL OR NOT public.is_organiser() THEN
    RAISE EXCEPTION 'FORBIDDEN: Organiser privileges required.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('justevent_reg_' || p_event_id));

  SELECT COUNT(*)::INTEGER INTO v_sb_confirmed
  FROM public.persistent_registrations
  WHERE event_id = p_event_id AND status = 'confirmed';

  v_open_slots := p_new_capacity - (GREATEST(0, COALESCE(p_base_confirmed_count, 0)) + v_sb_confirmed);
  IF v_open_slots <= 0 THEN
    RETURN 0;
  END IF;

  FOR v_rec IN
    SELECT *
    FROM public.persistent_registrations
    WHERE event_id = p_event_id AND status = 'waitlisted'
    ORDER BY waitlist_position ASC NULLS LAST, registered_at ASC
    LIMIT v_open_slots
    FOR UPDATE
  LOOP
    UPDATE public.persistent_registrations
    SET
      status = 'confirmed',
      qr_token = 'JE-QR-' || encode(gen_random_bytes(16), 'hex'),
      waitlist_position = NULL,
      updated_at = NOW()
    WHERE id = v_rec.id;

    INSERT INTO public.persistent_notifications (user_id, event_id, type, title, message)
    VALUES (
      v_rec.participant_id,
      p_event_id,
      'waitlist_promoted',
      'Seat Confirmed: ' || COALESCE(p_event_title, 'Event'),
      'Additional seats were released by the organiser and your registration is now confirmed. Your QR pass is ready.'
    );

    v_promoted_count := v_promoted_count + 1;
  END LOOP;

  WITH ordered AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY waitlist_position ASC NULLS LAST, registered_at ASC) AS new_pos
    FROM public.persistent_registrations
    WHERE event_id = p_event_id AND status = 'waitlisted'
  )
  UPDATE public.persistent_registrations r
  SET waitlist_position = o.new_pos, updated_at = NOW()
  FROM ordered o
  WHERE r.id = o.id;

  RETURN v_promoted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.promote_waitlist_on_capacity_increase(TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.promote_waitlist_on_capacity_increase(TEXT, INTEGER, INTEGER, TEXT) TO authenticated;

-- Organiser QR / Code / Email Check-In RPC + Automatic Verified Certificate Issuance
CREATE OR REPLACE FUNCTION public.checkin_persistent_registration(
  p_event_id TEXT,
  p_qr_or_code TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_reg public.persistent_registrations;
  v_trimmed TEXT := TRIM(COALESCE(p_qr_or_code, ''));
  v_event_title TEXT := 'Event';
  v_event_date TIMESTAMPTZ := NULL;
  v_venue TEXT := '';
  v_org_name TEXT := '';
  v_org_org TEXT := NULL;
  v_cert_code TEXT;
  v_is_owner BOOLEAN := FALSE;
BEGIN
  IF v_uid IS NULL OR NOT public.is_organiser() THEN
    RAISE EXCEPTION 'FORBIDDEN: Organiser sign-in required.' USING ERRCODE = '42501';
  END IF;

  -- Verify organiser owns this event in public.events (if UUID event)
  IF p_event_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT title, event_date, venue, organiser_name, organiser_organization, (organiser_id = v_uid)
    INTO v_event_title, v_event_date, v_venue, v_org_name, v_org_org, v_is_owner
    FROM public.events
    WHERE id = p_event_id::uuid;
  END IF;

  -- First search scoped to this event (QR token, registration code, or participant email)
  SELECT * INTO v_reg
  FROM public.persistent_registrations
  WHERE event_id = p_event_id
    AND (
      qr_token = v_trimmed
      OR UPPER(registration_code) = UPPER(v_trimmed)
      OR LOWER(participant_email) = LOWER(v_trimmed)
    )
  FOR UPDATE;

  -- If not found in this event, check if token/code belongs to another event owned by this organiser
  IF NOT FOUND THEN
    SELECT * INTO v_reg
    FROM public.persistent_registrations
    WHERE organiser_id = v_uid::text
      AND (qr_token = v_trimmed OR UPPER(registration_code) = UPPER(v_trimmed))
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'status', 'wrong_event',
        'message', 'Pass belongs to a different event, not "' || COALESCE(v_event_title, 'this event') || '".',
        'registration', to_jsonb(v_reg)
      );
    END IF;

    RETURN jsonb_build_object(
      'status', 'not_found',
      'message', 'No valid registration found for this pass or lookup query.'
    );
  END IF;

  IF NOT v_is_owner AND v_reg.organiser_id <> v_uid::text THEN
    RAISE EXCEPTION 'FORBIDDEN: Only the event organiser can check in attendees.' USING ERRCODE = '42501';
  END IF;

  IF v_reg.status <> 'confirmed' THEN
    RETURN jsonb_build_object(
      'status', 'not_confirmed',
      'message', CASE
        WHEN v_reg.status = 'waitlisted' THEN v_reg.participant_name || ' is currently on the waiting list and does not hold a confirmed seat.'
        ELSE 'This registration (' || v_reg.registration_code || ') was cancelled and is no longer valid for entry.'
      END,
      'registration', to_jsonb(v_reg)
    );
  END IF;

  IF v_reg.checked_in THEN
    RETURN jsonb_build_object(
      'status', 'duplicate',
      'message', 'Duplicate scan rejected. ' || v_reg.participant_name || ' already checked in.',
      'checked_in_at', v_reg.checked_in_at,
      'registration', to_jsonb(v_reg)
    );
  END IF;

  UPDATE public.persistent_registrations
  SET checked_in = TRUE, checked_in_at = NOW(), updated_at = NOW()
  WHERE id = v_reg.id
  RETURNING * INTO v_reg;

  -- Automatically issue verified digital certificate upon check-in
  v_cert_code := 'JE-CERT-' || UPPER(SUBSTRING(encode(gen_random_bytes(4), 'hex') FROM 1 FOR 8));
  INSERT INTO public.persistent_certificates (
    registration_id, event_id, organiser_id, participant_id, participant_name,
    event_title, event_date, venue, organiser_name, organiser_organization,
    certificate_code, template, status, issued_by
  )
  VALUES (
    v_reg.id, v_reg.event_id, v_uid::text, v_reg.participant_id, v_reg.participant_name,
    COALESCE(v_event_title, 'Event'), v_event_date, COALESCE(v_venue, ''),
    COALESCE(NULLIF(v_org_name, ''), 'Event Organiser'), v_org_org,
    v_cert_code, 'classic', 'active', v_uid
  )
  ON CONFLICT (registration_id) DO NOTHING;

  RETURN jsonb_build_object(
    'status', 'valid',
    'message', 'Verified entry for ' || v_reg.participant_name || ' (' || v_reg.registration_code || ').',
    'registration', to_jsonb(v_reg)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.checkin_persistent_registration(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.checkin_persistent_registration(TEXT, TEXT) TO authenticated;

-- Organiser broadcast notification RPC (safely inserts notifications for active registrants)
CREATE OR REPLACE FUNCTION public.notify_event_participants_atomic(
  p_event_id TEXT,
  p_type TEXT,
  p_title TEXT,
  p_message TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_count INTEGER := 0;
BEGIN
  IF v_uid IS NULL OR NOT public.is_organiser() THEN
    RAISE EXCEPTION 'FORBIDDEN: Organiser privileges required.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.persistent_notifications (user_id, event_id, type, title, message)
  SELECT r.participant_id, p_event_id, p_type, p_title, p_message
  FROM public.persistent_registrations r
  WHERE r.event_id = p_event_id
    AND r.organiser_id = v_uid::text
    AND r.status IN ('confirmed', 'waitlisted');

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_event_participants_atomic(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.notify_event_participants_atomic(TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- Public non-sensitive certificate verification RPC
CREATE OR REPLACE FUNCTION public.verify_persistent_certificate(p_code TEXT)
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
LANGUAGE SQL
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT
    c.certificate_code,
    c.status,
    c.template,
    c.participant_name,
    c.event_title,
    c.event_date,
    c.venue,
    c.organiser_name,
    c.organiser_organization,
    c.issued_at,
    c.revoked_at,
    c.revoked_reason
  FROM public.persistent_certificates c
  WHERE UPPER(c.certificate_code) = UPPER(TRIM(p_code))
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.verify_persistent_certificate(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_persistent_certificate(TEXT) TO anon, authenticated;

-- Refresh PostgREST schema cache immediately
NOTIFY pgrst, 'reload schema';
