-- =====================================================================
-- WinGames.club — admin dashboard, admin-decided results, private files
-- Apply AFTER 2026-12-14_redesign_backend.sql. Safe to re-run.
--
-- Part 5  Match results are settled only by an admin  (decision columns, refund type)
-- Part 6  Review columns for deposits, withdrawals and KYC
-- Part 7  Live wallet balance (Supabase Realtime on public.wallets)
-- Part 8  Private storage: screenshots, Aadhaar photos and deposit proofs
-- Part 9  SECURITY FIXES found while reviewing the live permissions (please read)
-- =====================================================================


-- ---------------------------------------------------------------------
-- Part 5 — Admin-decided match results
-- ---------------------------------------------------------------------
-- Games stay 'active' after both entry fees are taken. Only an admin moves them to
-- 'completed' (winner paid 2× the stake) or 'refunded' (each player gets the stake back).
ALTER TABLE public.games ADD COLUMN IF NOT EXISTS decided_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.games ADD COLUMN IF NOT EXISTS decided_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE public.games ADD COLUMN IF NOT EXISTS decision_note TEXT;
CREATE INDEX IF NOT EXISTS games_status_created_idx ON public.games (status, created_at DESC);
CREATE INDEX IF NOT EXISTS games_room_code_idx ON public.games (room_code);

-- "I lost" reports now point at the exact game (room codes can repeat across days).
ALTER TABLE public.match_loser_confirmations ADD COLUMN IF NOT EXISTS game_id UUID REFERENCES public.games(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS match_loser_confirmations_room_idx ON public.match_loser_confirmations (room_code);
CREATE INDEX IF NOT EXISTS match_verifications_room_idx ON public.match_verifications (room_code);

-- New transaction type for refunded games.
ALTER TABLE public.wallet_transactions DROP CONSTRAINT IF EXISTS wallet_transactions_type_check;
ALTER TABLE public.wallet_transactions ADD CONSTRAINT wallet_transactions_type_check
  CHECK (type IN ('deposit', 'withdrawal', 'win', 'referral', 'referral_bonus', 'admin_adjust',
                  'withdrawal_reversal', 'bet', 'signup_bonus', 'refund'));

-- Players report results through the server (POST /api/match-results), which checks they
-- played the game and attaches it to the right game. Block direct inserts from the browser.
DROP POLICY IF EXISTS "Match verifications can be created by owner" ON public.match_verifications;
DROP POLICY IF EXISTS "Match verifications can be updated by owner or admin" ON public.match_verifications;
DROP POLICY IF EXISTS "Match loser confirmations can be created by owner" ON public.match_loser_confirmations;

-- Allow the new 'refunded' game status.
ALTER TABLE public.games DROP CONSTRAINT IF EXISTS games_status_check;
ALTER TABLE public.games ADD CONSTRAINT games_status_check
  CHECK (status IN ('waiting', 'active', 'completed', 'abandoned', 'pending', 'refunded'));


-- ---------------------------------------------------------------------
-- Part 6 — Who reviewed what, and why
-- ---------------------------------------------------------------------
ALTER TABLE public.deposit_requests  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE public.deposit_requests  ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.deposit_requests  ADD COLUMN IF NOT EXISTS admin_note TEXT;
ALTER TABLE public.withdraw_requests ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE public.withdraw_requests ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.withdraw_requests ADD COLUMN IF NOT EXISTS admin_note TEXT;
ALTER TABLE public.kyc_submissions   ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE public.kyc_submissions   ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.kyc_submissions   ADD COLUMN IF NOT EXISTS reviewer_notes TEXT;


-- ---------------------------------------------------------------------
-- Part 7 — Live wallet balance in the app header
-- ---------------------------------------------------------------------
-- Realtime still respects row level security: players only receive their own wallet row.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'wallets'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.wallets;
  END IF;
END $$;


-- ---------------------------------------------------------------------
-- Part 8 — Private files
-- ---------------------------------------------------------------------
-- Nobody can open these from a public link any more. Players upload into their own
-- folder ("<their user id>/..."); admins see files through 15-minute signed links
-- that the server creates.
UPDATE storage.buckets SET public = false
WHERE id IN ('match-screenshots', 'kyc-documents', 'deposit-proofs');

-- Old rules: anyone could view screenshots and deposit proofs; uploads could go anywhere.
DROP POLICY IF EXISTS "Anyone can view match screenshots" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can view deposit proofs" ON storage.objects;
DROP POLICY IF EXISTS "Users can upload their own screenshots" ON storage.objects;
DROP POLICY IF EXISTS "Users can upload deposit proofs" ON storage.objects;
DROP POLICY IF EXISTS "Users can upload KYC documents" ON storage.objects;
-- (Kept: "Only admins or owner can view KYC documents", and the avatar rules — avatars stay public.)

DROP POLICY IF EXISTS "wingames_upload_own_folder" ON storage.objects;
CREATE POLICY "wingames_upload_own_folder" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id IN ('match-screenshots', 'kyc-documents', 'deposit-proofs')
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "wingames_read_own_files" ON storage.objects;
CREATE POLICY "wingames_read_own_files" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id IN ('match-screenshots', 'kyc-documents', 'deposit-proofs')
    AND (storage.foldername(name))[1] = auth.uid()::text
  );


-- ---------------------------------------------------------------------
-- Part 9 — SECURITY FIXES (please read)
-- ---------------------------------------------------------------------
-- Found by reading the live policies on 2026-12-15. Before this, any signed-in player could,
-- straight from the browser console:
--   (a) make themselves an admin            (profiles update/insert allowed any column)
--   (b) mark their own KYC as approved      (insert allowed any status)
--   (c) create a withdrawal request without any money being deducted
--   (d) change a game's stake / create fake games / move themselves into another game
--   (e) add fake transactions to their history (e.g. fake entry fees to skip play-through)
-- The website never needs these: money, games and results are written by the server
-- (service role, which bypasses these policies).

-- (a) Only an admin (or the server) can change who is an admin.
CREATE OR REPLACE FUNCTION public.protect_is_admin()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Decide by who is signed in, not by the database role: this function runs as its owner,
  -- so current_user would always look like 'postgres'. No signed-in user = SQL editor or
  -- migration; 'service_role' = the WinGames server.
  IF auth.uid() IS NULL OR coalesce(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.is_admin := false;
  ELSIF NEW.is_admin IS DISTINCT FROM OLD.is_admin AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an admin can change admin access' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS protect_is_admin ON public.profiles;
CREATE TRIGGER protect_is_admin BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_is_admin();

-- (b) KYC and deposit requests can only be created as 'pending'.
DROP POLICY IF EXISTS "KYC submissions can be created by owner" ON public.kyc_submissions;
CREATE POLICY "KYC submissions can be created by owner" ON public.kyc_submissions
  FOR INSERT WITH CHECK (auth.uid() = user_id AND status = 'pending');
DROP POLICY IF EXISTS "Deposit requests can be created by authenticated users" ON public.deposit_requests;
CREATE POLICY "Deposit requests can be created by authenticated users" ON public.deposit_requests
  FOR INSERT WITH CHECK (auth.uid() = user_id AND status = 'pending');

-- (c) Withdrawal requests are created only by the server, which deducts the money first.
DROP POLICY IF EXISTS "Withdraw requests can be created by authenticated users" ON public.withdraw_requests;

-- (d) Games and their players are written only by the server.
DROP POLICY IF EXISTS "Games can be created by authenticated users" ON public.games;
DROP POLICY IF EXISTS "Games can be updated by players and admins" ON public.games;
DROP POLICY IF EXISTS "Game players can be created by authenticated users" ON public.game_players;
DROP POLICY IF EXISTS "Game players can be updated by the player themselves or admins" ON public.game_players;

-- (e) Players may only log their own pending deposit; everything else is written by the server.
DROP POLICY IF EXISTS "Wallet transactions can be inserted by authenticated users or a" ON public.wallet_transactions;
DROP POLICY IF EXISTS "Wallet transactions can be inserted by authenticated users or admin" ON public.wallet_transactions;
DROP POLICY IF EXISTS "Players can log their own pending deposit" ON public.wallet_transactions;
CREATE POLICY "Players can log their own pending deposit" ON public.wallet_transactions
  FOR INSERT WITH CHECK ((auth.uid() = user_id AND type = 'deposit' AND status = 'pending') OR public.is_admin());
