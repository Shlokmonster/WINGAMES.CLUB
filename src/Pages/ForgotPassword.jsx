import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { LuChevronLeft, LuKeyRound, LuUser, LuMessageCircle, LuCheck, LuInfo } from 'react-icons/lu';

import { api } from '../lib/api';
import { Spinner } from '../Components/ui';
import { SITE } from '../config/site';

const PHONE_RE = /^[6-9]\d{9}$/;

/**
 * Password reset by support request.
 * Accounts use phone numbers (no real email), and SMS OTP costs money, so the
 * player files a request and an admin sets a temporary password, then sends it
 * to them on WhatsApp.
 */
export default function ForgotPassword() {
  const navigate = useNavigate();
  const [phone, setPhone] = useState('');
  const [username, setUsername] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  async function onSubmit(e) {
    e.preventDefault();
    setError('');
    if (!PHONE_RE.test(phone)) { setError('Enter the 10-digit mobile number you signed up with'); return; }
    setLoading(true);
    try {
      await api('/api/password-reset-requests', {
        method: 'POST',
        auth: false,
        body: { phone, username: username.trim() || null, note: note.trim() || null },
      });
      setDone(true);
    } catch (err) {
      setError(err.status === 429 ? 'You already sent a request recently. Our team will contact you soon.' : (err.message || 'Could not send your request. Please try again.'));
    } finally {
      setLoading(false);
    }
  }

  const waText = encodeURIComponent(`Hi, I forgot my WinGames password. My registered number is ${phone || '(your number)'}.`);

  if (done) {
    return (
      <div className="auth">
        <div className="auth-top" style={{ paddingTop: 40 }}>
          <span className="ico lg ok" style={{ margin: '0 auto 16px', width: 72, height: 72, borderRadius: 22 }}><LuCheck size={32} /></span>
          <h1>Request sent</h1>
          <p>Our support team will verify your account and send a <b>temporary password</b> to WhatsApp on <b>+91 {phone}</b>, usually within a few hours.</p>
        </div>
        <div className="card mt24">
          <ol className="howto">
            <li><span>We check that the number matches an account</span></li>
            <li><span>You get a temporary password on WhatsApp</span></li>
            <li><span>Sign in with it, then change it in <b>Account</b></span></li>
          </ol>
        </div>
        <a className="btn ok mt20" href={`${SITE.supportWhatsAppHref}?text=${waText}`} target="_blank" rel="noreferrer">
          <LuMessageCircle />Need it faster? Message us
        </a>
        <button className="btn ghost mt8" onClick={() => navigate('/auth')}>Back to sign in</button>
      </div>
    );
  }

  return (
    <div className="auth">
      <button className="icon-btn" aria-label="Back" onClick={() => navigate('/auth')}><LuChevronLeft /></button>
      <div className="auth-top">
        <span className="ico lg accent" style={{ margin: '10px auto 16px', width: 64, height: 64, borderRadius: 20 }}><LuKeyRound size={28} /></span>
        <h1>Forgot password?</h1>
        <p>Send a reset request. Our team will WhatsApp you a temporary password.</p>
      </div>

      <form className="mt24" onSubmit={onSubmit} noValidate>
        <div className="field">
          <label htmlFor="fp-phone">Registered mobile number</label>
          <div className={`input ${error ? 'err' : ''}`}>
            <span className="pre">+91</span><span className="sep" />
            <input id="fp-phone" type="tel" inputMode="numeric" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))} placeholder="98765 43210" autoComplete="tel-national" />
          </div>
          <span className="hint">We'll send the temporary password to WhatsApp on this number</span>
        </div>
        <div className="field">
          <label htmlFor="fp-user">Username <span className="faint">(helps us verify you)</span></label>
          <div className="input"><LuUser /><input id="fp-user" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Your WinGames username" maxLength={24} /></div>
        </div>
        <div className="field">
          <label htmlFor="fp-note">Anything else? <span className="faint">(optional)</span></label>
          <div className="input textarea"><textarea id="fp-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. last deposit amount, to prove it's your account" maxLength={300} /></div>
        </div>

        {error && <div className="banner danger mt16"><span>{error}</span></div>}

        <button type="submit" className="btn primary mt20" disabled={loading}>
          {loading && <Spinner />}{loading ? 'Sending…' : 'Send reset request'}
        </button>
      </form>

      <div className="banner info mt20"><LuInfo /><span>For your safety, support will never ask for your password or OTPs.</span></div>
      <p className="center small muted mt16">Remembered it? <Link to="/auth" className="accent" style={{ fontWeight: 700 }}>Sign in</Link></p>
    </div>
  );
}
