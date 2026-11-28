-- ============================================================================
-- SECURITY: make the "service role full access" policies service-role-only.
--                                                         NOT YET APPLIED
-- sql/001, 002 and 011 created
--   CREATE POLICY "service role full access" ON <table> USING (TRUE) WITH CHECK (TRUE);
-- with no TO clause, so it applies to EVERY role, including `anon`. Anyone with
-- this project's anon key (designed to be public) can read `clients` (dashboard
-- passwords, owner phones), `waitlist` (caller names + phones) and
-- `review_requests`. The service role bypasses RLS anyway, so these policies
-- grant nothing the app needs.
--
-- Safe to run: the receptionist only uses SUPABASE_SERVICE_ROLE_KEY server-side.
-- Run it in the receptionist's Supabase project (Vercel: receptionist-dashboard-vn2d
-- → SUPABASE_URL). The CRM database already has these tables locked (no policies).
-- ============================================================================

DROP POLICY IF EXISTS "service role full access" ON waitlist;
DROP POLICY IF EXISTS "service role full access" ON clients;
DROP POLICY IF EXISTS "service role full access" ON review_requests;

-- RLS stays enabled with no policies → anon/authenticated get nothing.
ALTER TABLE waitlist        ENABLE ROW LEVEL SECURITY;
ALTER TABLE clients         ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON waitlist, clients, review_requests FROM anon, authenticated;
DO $$ BEGIN
  REVOKE ALL ON calls, messages, opt_outs FROM anon, authenticated;
EXCEPTION WHEN undefined_table THEN NULL;
END $$;
