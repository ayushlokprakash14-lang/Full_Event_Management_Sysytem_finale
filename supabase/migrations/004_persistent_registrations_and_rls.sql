-- ============================================================================
-- JustEvent Migration 004: Permanent Supabase Registrations, Strict RLS & Atomic RPCs
-- Apply AFTER:
--   1. supabase/schema.sql
--   2. supabase/migrations/002_feature_expansion.sql
--   3. supabase/migrations/003_demo_data_and_auth_hardening.sql
-- ============================================================================

-- 1. Ensure proper PostgreSQL role grants so RLS policies execute cleanly
--    (Without table GRANTs, Supabase PostgREST returns 42501 permission denied
--     before RLS policies are even evaluated.)
GRANT USAGE ON SCHEMA public TO anon, authenticated;

GRANT SELECT ON public.events, public.event_schedule, public.demo_profiles TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.events, public.event_schedule TO authenticated;

GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.registrations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.notifications TO authenticated;
GRANT SELECT, INSERT ON public.announcements TO authenticated;
GRANT SELECT ON public.certificates TO anon, authenticated;
GRANT INSERT, UPDATE ON public.certificates TO authenticated;

-- 2. Backfill profiles for any existing Supabase Auth users missing a profile row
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

-- 3. Strengthen RLS on public.registrations so participants can manage only their own rows
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'registrations' AND policyname = 'Participants insert own registrations'
  ) THEN
    CREATE POLICY "Participants insert own registrations" ON public.registrations
      FOR INSERT WITH CHECK (participant_id = auth.uid());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'registrations' AND policyname = 'Participants cancel own registrations'
  ) THEN
    CREATE POLICY "Participants cancel own registrations" ON public.registrations
      FOR UPDATE USING (participant_id = auth.uid())
      WITH CHECK (participant_id = auth.uid());
  END IF;
END
$$;

-- 4. Permanent Registrations Table (supports ALL JustEvent events — both UUID events
--    and seeded catalog/demo events — bound strictly to auth.users(id) with UNIQUE duplicate guard)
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

-- Strict RLS Policies on public.persistent_registrations
-- Participants can ONLY read and manage their own rows (participant_id = auth.uid()).
-- Organisers can read and check-in registrations ONLY for events they own (organiser_id = auth.uid()::text).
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

-- 5. Aggregate public counts RPC (exposes ONLY counts per event_id — zero participant PII)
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

-- 6. Atomic Transactional Registration RPC
--    - Enforces auth.uid() (never trusts client-passed participant_id)
--    - Uses advisory transaction lock per event_id to prevent race conditions & overselling
--    - Enforces database-level UNIQUE(event_id, participant_id)
--    - Prevents duplicate confirmed/waitlisted registrations (raises ALREADY_REGISTERED)
--    - Cleanly reactivates cancelled registrations if capacity & deadline allow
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

  -- Serialize concurrent registrations for the same event within this transaction
  PERFORM pg_advisory_xact_lock(hashtext('justevent_reg_' || p_event_id));

  SELECT * INTO v_existing
  FROM public.persistent_registrations
  WHERE event_id = p_event_id AND participant_id = v_uid
  FOR UPDATE;

  IF FOUND AND v_existing.status IN ('confirmed', 'waitlisted') THEN
    RAISE EXCEPTION 'ALREADY_REGISTERED: You are already % for this event.', v_existing.status
      USING ERRCODE = '23505';
  END IF;

  -- Resolve participant name/email from profiles or fallback parameters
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

-- 7. Atomic Transactional Cancellation + Waitlist Promotion RPC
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

        -- Insert waitlist promotion notification if notifications table exists
        BEGIN
          INSERT INTO public.notifications (user_id, event_id, type, title, message)
          VALUES (
            v_next.participant_id,
            NULL,
            'waitlist_promoted',
            'Seat Confirmed: ' || COALESCE(p_event_title, 'Event'),
            'A seat opened up and you have been automatically promoted from the waitlist. Your digital QR entry pass is now ready.'
          );
        EXCEPTION WHEN OTHERS THEN
          -- Ignore if optional notification foreign key/profile constraint differs
          NULL;
        END;
      END IF;
    END IF;
  END IF;

  -- Re-sequence remaining waitlist positions deterministically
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

-- 8. Organiser QR Check-In RPC on persistent_registrations (enforces organiser ownership)
CREATE OR REPLACE FUNCTION public.checkin_persistent_registration(
  p_event_id TEXT,
  p_qr_or_code TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_reg public.persistent_registrations;
  v_trimmed TEXT := TRIM(COALESCE(p_qr_or_code, ''));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTHENTICATION_REQUIRED: Sign in required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_reg
  FROM public.persistent_registrations
  WHERE event_id = p_event_id
    AND (qr_token = v_trimmed OR UPPER(registration_code) = UPPER(v_trimmed))
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'invalid', 'message', 'No registration matched this QR token or pass code.');
  END IF;

  IF v_reg.organiser_id <> v_uid::text THEN
    RAISE EXCEPTION 'FORBIDDEN: Only the event organiser can check in attendees.' USING ERRCODE = '42501';
  END IF;

  IF v_reg.status <> 'confirmed' THEN
    RETURN jsonb_build_object('status', 'invalid', 'message', 'Only confirmed passes can be checked in.');
  END IF;

  IF v_reg.checked_in THEN
    RETURN jsonb_build_object(
      'status', 'duplicate',
      'message', 'Attendee was already checked in.',
      'checked_in_at', v_reg.checked_in_at,
      'registration', to_jsonb(v_reg)
    );
  END IF;

  UPDATE public.persistent_registrations
  SET checked_in = TRUE, checked_in_at = NOW(), updated_at = NOW()
  WHERE id = v_reg.id
  RETURNING * INTO v_reg;

  RETURN jsonb_build_object(
    'status', 'valid',
    'message', 'Check-in verified.',
    'registration', to_jsonb(v_reg)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.checkin_persistent_registration(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.checkin_persistent_registration(TEXT, TEXT) TO authenticated;
