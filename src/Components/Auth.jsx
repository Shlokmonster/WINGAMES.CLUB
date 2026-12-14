import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { LuLock, LuUser, LuGift, LuEye, LuEyeOff, LuArrowRight, LuShieldCheck, LuChevronLeft, LuCheck } from 'react-icons/lu';

import { supabase } from '../lib/supabase';
import { useSession } from '../lib/useSession';
import { api } from '../lib/api';
import { LogoMark, Spinner } from './ui';
import { RULES } from '../config/site';

// Accounts are keyed by phone. Supabase needs an email, so we derive one.
const phoneToEmail = (phone) => `${phone}@wingames.club`;
const PHONE_RE = /^[6-9]\d{9}$/;

function passwordStrength(pw) {
  let score = 0;
  if (pw.length >= 6) score += 1;
  if (pw.length >= 10) score += 1;
  if (/\d/.test(pw) && /[a-zA-Z]/.test(pw)) score += 1;
  return score; // 0..3
}

export default function Auth() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, refreshWallet } = useSession();

  const [mode, setMode] = useState('signin'); // 'signin' | 'signup'
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [username, setUsername] = useState('');
  const [referralCode, setReferralCode] = useState('');
  const [inviter, setInviter] = useState(null);
  const [agreed, setAgreed] = useState(false);
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(false);

  const isSignUp = mode === 'signup';
  const redirectTo = location.state?.from || '/';

  // Already signed in → leave the auth screen.
  useEffect(() => { if (user && !loading) navigate(redirectTo, { replace: true }); }, [user]); // eslint-disable-line react-hooks/exhaustive-deps

  // Referral links (/auth?ref=CODE) open on Sign up with the code filled in.
  useEffect(() => {
    const ref = new URLSearchParams(location.search).get('ref');
    if (ref) { setReferralCode(ref.toUpperCase()); setMode('signup'); }
  }, [location.search]);

  // Show who invited you, when the code matches a player.
  useEffect(() => {
    const code = referralCode.trim();
    if (code.length < 4) { setInviter(null); return undefined; }
    const t = setTimeout(async () => {
      const { data } = await supabase.from('profiles').select('username').eq('referral_code', code).maybeSingle();
      setInviter(data?.username || null);
    }, 350);
    return () => clearTimeout(t);
  }, [referralCode]);

  const switchMode = (m) => { setMode(m); setErrors({}); };

  function validate() {
    const e = {};
    if (isSignUp && !username.trim()) e.username = 'Choose a username';
    if (!PHONE_RE.test(phone)) e.phone = 'Enter a valid 10-digit mobile number';
    if (isSignUp && password.length < 6) e.password = 'Use at least 6 characters';
    if (!isSignUp && !password) e.password = 'Enter your password';
    if (isSignUp && !agreed) e.agreed = 'Please confirm you are 18+ and eligible';
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function linkReferral(newUserId) {
    const code = referralCode.trim();
    if (!code) return;
    const { data: referrer } = await supabase.from('profiles').select('id').eq('referral_code', code).maybeSingle();
    if (!referrer || referrer.id === newUserId) return;
    const { error } = await supabase.from('referrals').insert([
      { referrer_id: referrer.id, referred_id: newUserId, referral_code: code, status: 'pending' },
    ]);
    if (error) console.error('Error creating referral:', error.message);
  }

  async function handleSignUp() {
    const { data: { user: newUser }, error } = await supabase.auth.signUp({
      email: phoneToEmail(phone),
      password,
    });
    if (error) throw error;
    if (!newUser) return;

    const { error: profileError } = await supabase
      .from('profiles')
      .insert([{ id: newUser.id, username: username.trim(), updated_at: new Date() }]);
    if (profileError) throw profileError;

    try { await linkReferral(newUser.id); } catch (e) { console.error('Referral link failed:', e.message); }

    // ₹50 welcome bonus — credited by the server, once per account.
    try {
      await api('/api/signup-bonus', { method: 'POST' });
      await refreshWallet();
      toast.success(`Welcome! ₹${RULES.signupBonus} bonus added to your wallet.`);
    } catch (e) {
      console.error('Signup bonus failed:', e.message);
      toast.success('Account created. Welcome to WinGames!');
    }
    navigate('/', { replace: true });
  }

  async function handleSignIn() {
    const { error } = await supabase.auth.signInWithPassword({ email: phoneToEmail(phone), password });
    if (error) {
      if (/invalid login/i.test(error.message)) throw new Error('Wrong mobile number or password');
      throw error;
    }
    navigate(redirectTo, { replace: true });
  }

  async function onSubmit(e) {
    e.preventDefault();
    if (!validate()) return;
    setLoading(true);
    try {
      if (isSignUp) await handleSignUp();
      else await handleSignIn();
    } catch (err) {
      const msg = /already registered/i.test(err.message) ? 'This mobile number already has an account. Sign in instead.' : err.message;
      setErrors({ form: msg });
    } finally {
      setLoading(false);
    }
  }

  const strength = passwordStrength(password);

  return (
    <div className="auth">
      <button className="icon-btn" aria-label="Back to home" onClick={() => navigate('/')}><LuChevronLeft /></button>

      <div className="auth-top">
        <LogoMark size="lg" />
        <h1>{isSignUp ? 'Create your account' : 'Welcome back'}</h1>
        <p>{isSignUp ? `Get ₹${RULES.signupBonus} free when you sign up.` : 'Sign in to join battles and withdraw winnings.'}</p>
      </div>

      <div className="seg accent mt20" role="tablist">
        <button type="button" role="tab" aria-selected={!isSignUp} className={!isSignUp ? 'on' : ''} onClick={() => switchMode('signin')}>Sign in</button>
        <button type="button" role="tab" aria-selected={isSignUp} className={isSignUp ? 'on' : ''} onClick={() => switchMode('signup')}>Sign up</button>
      </div>

      {isSignUp && inviter && (
        <div className="banner accent mt16"><LuGift /><span>Invited by <b>{inviter}</b>. Your referral code is applied.</span></div>
      )}

      <form className="mt20" onSubmit={onSubmit} noValidate>
        {isSignUp && (
          <div className="field">
            <label htmlFor="username">Username</label>
            <div className={`input ${errors.username ? 'err' : ''}`}>
              <LuUser />
              <input id="username" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="ludo_king_22" autoComplete="username" maxLength={24} />
            </div>
            {errors.username ? <span className="hint err">{errors.username}</span> : <span className="hint">Shown to opponents in battles</span>}
          </div>
        )}

        <div className="field">
          <label htmlFor="phone">Mobile number</label>
          <div className={`input ${errors.phone ? 'err' : ''}`}>
            <span className="pre">+91</span><span className="sep" />
            <input id="phone" type="tel" inputMode="numeric" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))} placeholder="98765 43210" autoComplete="tel-national" />
          </div>
          {errors.phone && <span className="hint err">{errors.phone}</span>}
        </div>

        <div className="field">
          <label htmlFor="password">Password</label>
          <div className={`input ${errors.password ? 'err' : ''}`}>
            <LuLock />
            <input id="password" type={showPw ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={isSignUp ? 'At least 6 characters' : 'Your password'} autoComplete={isSignUp ? 'new-password' : 'current-password'} />
            <button type="button" className="eye" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'Hide password' : 'Show password'}>
              {showPw ? <LuEyeOff size={16} /> : <LuEye size={16} />}
            </button>
          </div>
          {errors.password && <span className="hint err">{errors.password}</span>}
          {isSignUp && password && !errors.password && (
            <div className="strength">
              {[0, 1, 2].map((i) => <i key={i} className={i < strength ? `s${strength}` : ''} />)}
              <span className="xs muted">{['Too short', 'Weak', 'Good', 'Strong'][strength]}</span>
            </div>
          )}
          {!isSignUp && <Link to="/forgot-password" className="xs accent forgot">Forgot password?</Link>}
        </div>

        {isSignUp && (
          <div className="field">
            <label htmlFor="ref">Referral code <span className="faint">(optional)</span></label>
            <div className="input">
              <LuGift />
              <input id="ref" value={referralCode} onChange={(e) => setReferralCode(e.target.value.toUpperCase())} placeholder="e.g. RAHUL7QX" maxLength={12} />
              {inviter && <LuCheck size={16} style={{ color: 'var(--ok)' }} />}
            </div>
          </div>
        )}

        {isSignUp && (
          <>
            <label className="check mt16">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              <span>I am 18 or older and don't live in {RULES.restrictedStates.join(', ')}.</span>
            </label>
            {errors.agreed && <span className="hint err">{errors.agreed}</span>}
          </>
        )}

        {errors.form && <div className="banner danger mt16"><span>{errors.form}</span></div>}

        <button type="submit" className="btn primary mt20" disabled={loading}>
          {loading ? <Spinner /> : null}
          {loading ? 'Please wait…' : isSignUp ? 'Create account' : <>Sign in<LuArrowRight /></>}
        </button>
      </form>

      <p className="center small muted mt16">
        {isSignUp ? 'Already have an account? ' : 'New here? '}
        <button type="button" className="accent" style={{ fontWeight: 700 }} onClick={() => switchMode(isSignUp ? 'signin' : 'signup')}>
          {isSignUp ? 'Sign in' : 'Create an account'}
        </button>
      </p>

      <div className="banner info mt20"><LuShieldCheck /><span>Your number is only used to sign in. We never share it or send promo SMS.</span></div>
    </div>
  );
}
