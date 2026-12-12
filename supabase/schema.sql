-- JustEvent — Normalized PostgreSQL Schema & Row Level Security (RLS) Policies
-- Compatible with Supabase PostgreSQL 15+

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Profiles (extends auth.users)
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('participant', 'organiser')),
  organization TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Events
CREATE TABLE IF NOT EXISTS public.events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organiser_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  image_url TEXT,
  venue TEXT NOT NULL,
  event_date TIMESTAMPTZ NOT NULL,
  registration_deadline TIMESTAMPTZ NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  category TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'completed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Event Schedule (Chronological Timeline)
CREATE TABLE IF NOT EXISTS public.event_schedule (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- 4. Registrations (Confirmed, Waitlisted, Cancelled + QR Pass + Check-In)
CREATE TABLE IF NOT EXISTS public.registrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  participant_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  registration_code TEXT NOT NULL UNIQUE,
  qr_token TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('confirmed', 'waitlisted', 'cancelled')),
  waitlist_position INTEGER,
  checked_in BOOLEAN NOT NULL DEFAULT FALSE,
  checked_in_at TIMESTAMPTZ,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, participant_id)
);

-- 5. Announcements
CREATE TABLE IF NOT EXISTS public.announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  organiser_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'info' CHECK (priority IN ('info', 'update', 'urgent')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. In-App Notifications (Waitlist promotions & critical alerts)
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  event_id UUID REFERENCES public.events(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Participation Certificates (Issued only to checked-in attendees)
CREATE TABLE IF NOT EXISTS public.certificates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id UUID NOT NULL UNIQUE REFERENCES public.registrations(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  participant_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  certificate_code TEXT NOT NULL UNIQUE,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for query performance
CREATE INDEX IF NOT EXISTS idx_events_status_date ON public.events (status, event_date);
CREATE INDEX IF NOT EXISTS idx_events_organiser ON public.events (organiser_id);
CREATE INDEX IF NOT EXISTS idx_registrations_event_status ON public.registrations (event_id, status);
CREATE INDEX IF NOT EXISTS idx_registrations_participant ON public.registrations (participant_id);
CREATE INDEX IF NOT EXISTS idx_registrations_qr_token ON public.registrations (qr_token);
CREATE INDEX IF NOT EXISTS idx_schedule_event_order ON public.event_schedule (event_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_announcements_event ON public.announcements (event_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON public.notifications (user_id, is_read, created_at DESC);

-- Enable Row Level Security (RLS)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.certificates ENABLE ROW LEVEL SECURITY;

-- Helper function to verify organiser role
CREATE OR REPLACE FUNCTION public.is_organiser()
RETURNS BOOLEAN LANGUAGE SQL SECURITY DEFINER STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'organiser'
  );
$$;

-- Profiles policies
CREATE POLICY "Users can view own profile" ON public.profiles
  FOR SELECT USING (auth.uid() = id);
CREATE POLICY "Users can update own profile" ON public.profiles
  FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

-- Events policies
CREATE POLICY "Published events are viewable by everyone" ON public.events
  FOR SELECT USING (status IN ('published', 'completed') OR organiser_id = auth.uid());
CREATE POLICY "Organisers can create own events" ON public.events
  FOR INSERT WITH CHECK (public.is_organiser() AND organiser_id = auth.uid());
CREATE POLICY "Organisers can update own events" ON public.events
  FOR UPDATE USING (public.is_organiser() AND organiser_id = auth.uid());
CREATE POLICY "Organisers can delete own draft events" ON public.events
  FOR DELETE USING (public.is_organiser() AND organiser_id = auth.uid() AND status = 'draft');

-- Schedule policies
CREATE POLICY "Schedule readable if event is visible" ON public.event_schedule
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = event_schedule.event_id
        AND (e.status IN ('published', 'completed') OR e.organiser_id = auth.uid())
    )
  );
CREATE POLICY "Organisers manage own event schedule" ON public.event_schedule
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = event_schedule.event_id AND e.organiser_id = auth.uid()
    )
  );

-- Registrations policies
CREATE POLICY "Participants view own registrations; organisers view their event registrations" ON public.registrations
  FOR SELECT USING (
    participant_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.events e WHERE e.id = registrations.event_id AND e.organiser_id = auth.uid()
    )
  );
CREATE POLICY "Organisers update check-in on their events" ON public.registrations
  FOR UPDATE USING (
    EXISTS (
      SELECT 1 FROM public.events e WHERE e.id = registrations.event_id AND e.organiser_id = auth.uid()
    )
  );

-- Announcements policies
CREATE POLICY "Registered participants and organisers read announcements" ON public.announcements
  FOR SELECT USING (
    organiser_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.registrations r
      WHERE r.event_id = announcements.event_id
        AND r.participant_id = auth.uid()
        AND r.status IN ('confirmed', 'waitlisted')
    )
  );
CREATE POLICY "Organisers publish announcements for own events" ON public.announcements
  FOR INSERT WITH CHECK (
    public.is_organiser()
    AND organiser_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.events e WHERE e.id = announcements.event_id AND e.organiser_id = auth.uid()
    )
  );

-- Notifications policies
CREATE POLICY "Users manage own notifications" ON public.notifications
  FOR ALL USING (user_id = auth.uid());

-- Certificates policies
CREATE POLICY "Participants view own certificates" ON public.certificates
  FOR SELECT USING (participant_id = auth.uid());

-- Transactional RPC: Register for Event (Capacity + Deadline + Duplicate + Waitlist)
CREATE OR REPLACE FUNCTION public.register_for_event(p_event_id UUID)
RETURNS public.registrations
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_event public.events;
  v_confirmed_count INTEGER;
  v_waitlist_pos INTEGER;
  v_reg public.registrations;
  v_code TEXT;
  v_qr TEXT;
BEGIN
  SELECT * INTO v_event FROM public.events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found';
  END IF;
  IF v_event.status <> 'published' THEN
    RAISE EXCEPTION 'Event is not open for registration';
  END IF;
  IF NOW() > v_event.registration_deadline THEN
    RAISE EXCEPTION 'Registration deadline has passed';
  END IF;

  SELECT COUNT(*) INTO v_confirmed_count
  FROM public.registrations
  WHERE event_id = p_event_id AND status = 'confirmed';

  v_code := 'JE-' || UPPER(SUBSTRING(encode(gen_random_bytes(4), 'hex') FROM 1 FOR 6));

  IF v_confirmed_count < v_event.capacity THEN
    v_qr := 'JE-QR-' || encode(gen_random_bytes(16), 'hex');
    INSERT INTO public.registrations (event_id, participant_id, registration_code, qr_token, status)
    VALUES (p_event_id, auth.uid(), v_code, v_qr, 'confirmed')
    RETURNING * INTO v_reg;
  ELSE
    SELECT COALESCE(MAX(waitlist_position), 0) + 1 INTO v_waitlist_pos
    FROM public.registrations
    WHERE event_id = p_event_id AND status = 'waitlisted';

    INSERT INTO public.registrations (event_id, participant_id, registration_code, status, waitlist_position)
    VALUES (p_event_id, auth.uid(), v_code, 'waitlisted', v_waitlist_pos)
    RETURNING * INTO v_reg;
  END IF;

  RETURN v_reg;
END;
$$;
