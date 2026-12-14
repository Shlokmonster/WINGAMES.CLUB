-- =====================================================================
-- WinGames.club — backend changes for the Neon Arena redesign
-- Run once in the Supabase SQL editor (Dashboard → SQL → New query).
-- Safe to re-run: every statement is idempotent.
--
-- Part 1  ₹50 welcome bonus        (new transaction type + once-per-user index)
-- Part 2  find_user_id_by_email   (used when support resets a password)
-- Part 3  Password reset requests  (forgot-password via support)
-- Part 4  SECURITY FIX: players could edit their own wallet balance
-- =====================================================================


-- ---------------------------------------------------------------------
-- Part 1 — Welcome bonus
-- ---------------------------------------------------------------------
ALTER TABLE public.wallet_transactions DROP CONSTRAINT IF EXISTS wallet_transactions_type_check;
ALTER TABLE public.wallet_transactions ADD CONSTRAINT wallet_transactions_type_check
  CHECK (type IN ('deposit', 'withdrawal', 'win', 'referral', 'referral_bonus', 'admin_adjust',
                  'withdrawal_reversal', 'bet', 'signup_bonus'));

-- At most one welcome bonus per account, enforced by the database.
CREATE UNIQUE INDEX IF NOT EXISTS wallet_transactions_one_signup_bonus
  ON public.wallet_transactions (user_id) WHERE type = 'signup_bonus';


-- ---------------------------------------------------------------------
-- Part 2 — Server helper (service role only)
-- ---------------------------------------------------------------------
-- Look up an auth user by email (accounts use "<phone>@wingames.club").
CREATE OR REPLACE FUNCTION public.find_user_id_by_email(p_email TEXT)
RETURNS UUID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT id FROM auth.users WHERE lower(email) = lower(p_email) LIMIT 1;
$$;

-- Never callable from the browser — only the server's service-role key may use it.
-- (Older drafts of this file created wallet_adjust / wallet_debit; they are no longer used.)
DROP FUNCTION IF EXISTS public.wallet_adjust(UUID, NUMERIC);
DROP FUNCTION IF EXISTS public.wallet_debit(UUID, NUMERIC);
REVOKE ALL ON FUNCTION public.find_user_id_by_email(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_user_id_by_email(TEXT) TO service_role;


-- ---------------------------------------------------------------------
-- Part 3 — Password reset requests (handled by support)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.password_reset_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT NOT NULL,
  username TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved', 'rejected')),
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  resolved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS password_reset_requests_phone_idx ON public.password_reset_requests (phone, created_at DESC);

-- Only the server (service role) writes these; admins may read them from the dashboard.
ALTER TABLE public.password_reset_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Reset requests viewable by admin" ON public.password_reset_requests;
CREATE POLICY "Reset requests viewable by admin" ON public.password_reset_requests
  FOR SELECT USING (public.is_admin());


-- ---------------------------------------------------------------------
-- Part 4 — SECURITY FIX (please read)
-- ---------------------------------------------------------------------
-- The old policy "Wallets can be updated by owner or admin" let any signed-in
-- player run  supabase.from('wallets').update({ balance: 999999 })  from the
-- browser console. Withdrawals now go through the server (POST /api/withdrawals),
-- so the browser no longer needs to write balances at all.
--
-- After this:
--   * players can still READ their wallet and CREATE an empty one (balance 0)
--   * only admins (or the server's service role) can change balances
DROP POLICY IF EXISTS "Wallets can be updated by owner or admin" ON public.wallets;
DROP POLICY IF EXISTS "Wallets can be updated by admin" ON public.wallets;
CREATE POLICY "Wallets can be updated by admin" ON public.wallets
  FOR UPDATE USING (public.is_admin());

DROP POLICY IF EXISTS "Wallets can be inserted by owner" ON public.wallets;
CREATE POLICY "Wallets can be inserted by owner" ON public.wallets
  FOR INSERT WITH CHECK (
    auth.uid() = user_id AND balance = 0 AND total_deposited = 0 AND total_bet_amount = 0
  );
