-- ============================================================================
-- JustEvent Migration 003: Auth Trigger Hardening + Rich Event Fields + RLS-Safe Demo Directory
-- Apply AFTER supabase/schema.sql and supabase/migrations/002_feature_expansion.sql
-- ============================================================================

-- 1. Ensure profiles can be inserted by their own authenticated user (fallback if trigger hasn't run)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'Users can insert own profile'
  ) THEN
    CREATE POLICY "Users can insert own profile" ON public.profiles
      FOR INSERT WITH CHECK (auth.uid() = id);
  END IF;
END
$$;

-- 2. Add optional profile metadata columns
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS bio TEXT NOT NULL DEFAULT '';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS interests JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_url TEXT;

-- 3. Automatic profile provisioning on Supabase Auth signup/confirmation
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

-- 4. Rich event metadata columns (non-destructive)
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS end_date TIMESTAMPTZ;
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS event_mode TEXT NOT NULL DEFAULT 'offline'
  CHECK (event_mode IN ('offline', 'online', 'hybrid'));
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS entry_fee NUMERIC(10, 2) NOT NULL DEFAULT 0
  CHECK (entry_fee >= 0);
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR';
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_events_category_mode ON public.events (category, event_mode);
CREATE INDEX IF NOT EXISTS idx_events_is_demo ON public.events (is_demo);

-- 5. Dedicated RLS-Safe Read-Only Demo Profiles Table
-- Never inserts fake auth.users records, never stores credentials, and never weakens RLS.
CREATE TABLE IF NOT EXISTS public.demo_profiles (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('participant', 'organiser')),
  organization TEXT,
  headline TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  interests JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_demo BOOLEAN NOT NULL DEFAULT TRUE CHECK (is_demo = TRUE),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.demo_profiles ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'demo_profiles' AND policyname = 'Public read-only access to demo profiles'
  ) THEN
    CREATE POLICY "Public read-only access to demo profiles" ON public.demo_profiles
      FOR SELECT USING (is_demo = TRUE);
  END IF;
END
$$;

-- Idempotent seed of the 17 realistic demo profiles (5 organisers + 12 participants)
INSERT INTO public.demo_profiles (id, full_name, role, organization, headline, bio, interests)
VALUES
  ('demo-org-tech-club', 'University Technical Club', 'organiser', 'University Technical Club · CSE Dept', 'Student-run engineering & hackathon collective', 'Student-run engineering guild hosting national hackathons, AI workshops, and developer bootcamps.', '["Hackathons","AI & ML","Full Stack","Cybersecurity"]'::jsonb),
  ('demo-org-cultural', 'College Cultural Committee', 'organiser', 'College Cultural Committee', 'Campus festivals, music, dance & arts curation', 'Organising flagship campus festivals, live music nights, dance championships, and fine arts exhibitions.', '["Music","Dance","Photography","Campus Fest"]'::jsonb),
  ('demo-org-ecell', 'Entrepreneurship Cell', 'organiser', 'Entrepreneurship Cell (E-Cell)', 'Startup incubation, founder talks & pitch days', 'Campus startup incubator connecting student founders with venture mentors, angel investors, and industry leaders.', '["Startups","Venture Capital","Product Strategy","Careers"]'::jsonb),
  ('demo-org-sports', 'Sports Committee', 'organiser', 'University Sports Committee', 'Inter-college athletics, marathons & chess', 'Managing inter-collegiate tournaments, endurance marathons, and strategy competitions across campus.', '["Cricket","Football","Marathon","Chess"]'::jsonb),
  ('demo-org-innovation', 'Student Innovation Society', 'organiser', 'Student Innovation & Community Society', 'Career development, social impact & sustainability', 'Bridging academic learning with career readiness, community volunteering, and sustainability initiatives.', '["Career Growth","Sustainability","Volunteering","Public Speaking"]'::jsonb),
  ('demo-part-aarav', 'Aarav Sharma', 'participant', 'B.Tech CSE · Year 3', 'Full-Stack Developer & Open-Source Maintainer', 'Building distributed web apps and looking for hackathon teammates in TypeScript and Rust.', '["Full Stack","AI & ML","Hackathons","Cloud"]'::jsonb),
  ('demo-part-priya', 'Priya Nair', 'participant', 'M.Tech Data Science', 'Applied ML Researcher', 'Focused on NLP, multimodal models, and reproducible ML pipelines.', '["AI & ML","Data Science","Research","Python"]'::jsonb),
  ('demo-part-rohan', 'Rohan Deshmukh', 'participant', 'B.Tech Cybersecurity', 'AppSec Enthusiast & CTF Player', 'Regular CTF competitor exploring zero-trust networks and cloud hardening.', '["Cybersecurity","Linux","Cloud","Hackathons"]'::jsonb),
  ('demo-part-ananya', 'Ananya Verma', 'participant', 'MBA Innovation', 'Product Strategy & Early-Stage Ventures', 'Passionate about B2B SaaS go-to-market strategy and student startup ecosystems.', '["Startups","Product","Business","Pitching"]'::jsonb),
  ('demo-part-kabir', 'Kabir Malhotra', 'participant', 'B.Des Interaction Design', 'Visual Designer & Event Photographer', 'Designing accessible interfaces and capturing candid campus festival stories.', '["Design","Photography","Art","Cultural"]'::jsonb),
  ('demo-part-meera', 'Meera Krishnan', 'participant', 'B.Tech Electronics', 'Robotics & Embedded Systems Builder', 'Combining hardware prototyping with community outreach and STEM mentoring.', '["Hardware","Volunteering","Sustainability","Hackathons"]'::jsonb),
  ('demo-part-vikram', 'Vikram Patel', 'participant', 'B.Sc Economics', 'University Chess & Athletics Captain', 'Competitive chess player and distance runner training for the city half-marathon.', '["Chess","Marathon","Sports","Finance"]'::jsonb),
  ('demo-part-sneha', 'Sneha Joshi', 'participant', 'B.A. Performing Arts', 'Contemporary Dancer & Stage Coordinator', 'Choreographer and indie music enthusiast active across inter-college cultural fests.', '["Dance","Music","Cultural","Photography"]'::jsonb),
  ('demo-part-dev', 'Devansh Gupta', 'participant', 'Final Year Placements', 'Aspiring Software Engineer', 'Preparing for systems design interviews and refining full-stack portfolio projects.', '["Careers","Resume","Full Stack","Algorithms"]'::jsonb),
  ('demo-part-ishita', 'Ishita Chatterjee', 'participant', 'M.Sc Environmental Studies', 'Climate Action & Campus Sustainability Lead', 'Organising urban tree plantations, waste audits, and blood donation drives.', '["Environment","Volunteering","Community","Health"]'::jsonb),
  ('demo-part-arjun', 'Arjun Reddy', 'participant', 'BBA Entrepreneurship', 'Student Founder & Angel Network Fellow', 'Co-founding a campus logistics startup and networking with seed investors.', '["Startups","Investing","Networking","Sports"]'::jsonb),
  ('demo-part-tanya', 'Tanya Kapoor', 'participant', 'B.Tech Information Technology', 'UI Engineer & Technical Writer', 'Loves developer tooling, design systems, and hosting hands-on coding sessions.', '["Full Stack","Design","Careers","AI & ML"]'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- Seed Note:
-- On the Express + SQLite runtime (used in local dev & preview), the full
-- 28-event dataset (schedules, waitlists, check-ins, budgets, feedback,
-- lost & found, networking, and certificates including JE-CERT-DEMO2026) is
-- seeded automatically and idempotently on server startup by:
--   src/server/seedDemoData.ts
-- ============================================================================
