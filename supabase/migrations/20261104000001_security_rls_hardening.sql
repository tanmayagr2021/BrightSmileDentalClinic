-- ============================================================
-- Security hardening: RLS gaps found in the Nov 2026 security review.
-- Idempotent (IF EXISTS / DROP-then-CREATE) because production's schema was
-- partly applied out-of-band and may not match this repo's history exactly.
--
-- All public writes already go through Next.js API routes using the service
-- role (which bypasses RLS), so none of the removed anon policies are used by
-- the application. Verified: no browser-side code writes to these tables.
-- ============================================================

-- ── 1. appointment_tokens: stop anonymous token enumeration ───────────
-- The old policy's USING clause never compared the token value, so any anon
-- or authenticated caller could list every active cancellation token and then
-- cancel any patient's appointment via /api/appointments/cancel.
-- Token lookups happen server-side with the service role, so no public
-- SELECT policy is needed at all.
DROP POLICY IF EXISTS "Public read token by value" ON public.appointment_tokens;
REVOKE ALL ON public.appointment_tokens FROM anon;

-- ── 2. showcase_slides: RLS was never enabled ─────────────────────────
-- Without RLS, Supabase's default grants let the public anon key INSERT,
-- UPDATE and DELETE homepage slides directly over the REST API.
ALTER TABLE public.showcase_slides ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read visible showcase_slides" ON public.showcase_slides;
CREATE POLICY "Public read visible showcase_slides"
    ON public.showcase_slides FOR SELECT
    USING (is_visible = true);

DROP POLICY IF EXISTS "Admin manage showcase_slides" ON public.showcase_slides;
CREATE POLICY "Admin manage showcase_slides"
    ON public.showcase_slides FOR ALL
    USING (public.is_admin())
    WITH CHECK (public.is_admin());

-- ── 3. Remove unused anonymous INSERT policies ─────────────────────────
-- These let anyone holding the public anon key write directly to the
-- database, skipping the API's validation, length limits and rate limiting
-- (e.g. flooding medical_histories with junk or abusive content).
DROP POLICY IF EXISTS "Anon insert contact_submissions"    ON public.contact_submissions;
DROP POLICY IF EXISTS "Anon insert newsletter_subscribers" ON public.newsletter_subscribers;
DROP POLICY IF EXISTS "public_insert_medical_histories"    ON public.medical_histories;
DROP POLICY IF EXISTS "public_insert_ai_chat_logs"         ON public.ai_chat_logs;

-- ── Post-apply verification (run in the SQL editor; expect zero rows) ──
--   SELECT tablename FROM pg_tables
--    WHERE schemaname = 'public' AND rowsecurity = false;
--   SELECT tablename, policyname, cmd FROM pg_policies
--    WHERE schemaname = 'public'
--      AND roles::text[] && ARRAY['anon','public']
--      AND cmd IN ('INSERT','UPDATE','DELETE','ALL')
--      AND (with_check = 'true' OR qual = 'true');
