import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from './supabase';
import { SessionContext } from './useSession';

/**
 * One place for "who is signed in", their profile and their wallet balance.
 * Replaces the separate session/wallet fetching that Navbar, Sidebar,
 * Profile and ProtectedRoute each used to do on their own.
 */

async function loadProfile(userId) {
  let { data, error } = await supabase
    .from('profiles')
    .select('username, avatar_url, referral_code, is_admin')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) {
    // Self-heal: a signup that failed half-way can leave a user without a profile.
    const username = 'user' + Math.floor(100000 + Math.random() * 900000);
    const res = await supabase
      .from('profiles')
      .insert([{ id: userId, username }])
      .select('username, avatar_url, referral_code, is_admin')
      .single();
    if (res.error) throw res.error;
    data = res.data;
  }
  return data;
}

async function loadBalance(userId) {
  let { data, error } = await supabase.from('wallets').select('balance').eq('user_id', userId).single();
  if (error && error.code === 'PGRST116') {
    const res = await supabase.from('wallets').insert([{ user_id: userId, balance: 0 }]).select().single();
    if (res.error) throw res.error;
    data = res.data;
  } else if (error) {
    throw error;
  }
  return Number(data?.balance || 0);
}

export function SessionProvider({ children }) {
  const [session, setSession] = useState(null);
  const [ready, setReady] = useState(false);
  const [profile, setProfile] = useState(null);
  const [balance, setBalance] = useState(null);

  const user = session?.user ?? null;

  // Reads the current session itself, so it's safe to call right after sign-up
  // (before React has re-rendered with the new user).
  const refreshWallet = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    const uid = data.session?.user?.id;
    if (!uid) return;
    try { setBalance(await loadBalance(uid)); }
    catch (e) { console.error('Wallet load failed:', e.message); }
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!user) return;
    try { setProfile(await loadProfile(user.id)); }
    catch (e) { console.error('Profile load failed:', e.message); }
  }, [user]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setReady(true);
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!user) { setProfile(null); setBalance(null); return; }
    refreshProfile();
    refreshWallet();
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the balance chip live when the wallet row changes (deductions, wins, admin credits).
  useEffect(() => {
    if (!user) return undefined;
    const channel = supabase
      .channel(`wallet-${user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wallets', filter: `user_id=eq.${user.id}` },
        (payload) => { if (payload.new?.balance !== undefined) setBalance(Number(payload.new.balance)); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const signOut = useCallback(() => supabase.auth.signOut(), []);

  const value = useMemo(() => ({
    ready, session, user, profile, balance,
    username: profile?.username || '',
    refreshWallet, refreshProfile, setProfile, signOut,
  }), [ready, session, user, profile, balance, refreshWallet, refreshProfile, signOut]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
