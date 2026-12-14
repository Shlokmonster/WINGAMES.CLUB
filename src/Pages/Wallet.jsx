import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import {
  LuArrowDown, LuArrowUp, LuLock, LuHistory, LuGift, LuShieldCheck, LuDices, LuChevronRight,
  LuCheck, LuUpload, LuQrCode, LuCreditCard, LuSparkles,
} from 'react-icons/lu';

import scanner from '../assets/scanner.jpeg';
import { supabase } from '../lib/supabase';
import { useSession } from '../lib/useSession';
import { api } from '../lib/api';
import { rupees } from '../lib/format';
import { CopyButton, EmptyState, Lightbox, MiniSteps, PageBar, Spinner } from '../Components/ui';
import TxRow from '../Components/wallet/TxRow';
import { SITE, RULES, DEPOSIT_CHIPS, WITHDRAW_CHIPS } from '../config/site';

/** Server-computed withdrawal eligibility (play-through, welcome-bonus rule, KYC status). */
function useWalletSummary() {
  const [summary, setSummary] = useState(null);
  const load = useCallback(() => api('/api/wallet/summary').then(setSummary).catch((e) => {
    console.error('Wallet summary failed:', e.message);
    setSummary({ error: true });
  }), []);
  useEffect(() => { load(); }, [load]);
  return [summary, load];
}

export default function Wallet() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'wallet';
  const setTab = (t) => setParams(t === 'wallet' ? {} : { tab: t });
  const { balance, refreshWallet } = useSession();
  const [summary, reloadSummary] = useWalletSummary();

  const afterChange = () => { refreshWallet(); reloadSummary(); };

  if (tab === 'deposit') return <Deposit onBack={() => setTab('wallet')} onDone={afterChange} />;
  if (tab === 'withdraw') return <Withdraw balance={balance} summary={summary} onBack={() => setTab('wallet')} onDone={afterChange} />;
  return <Overview balance={balance} summary={summary} setTab={setTab} />;
}

// ---------------------------------------------------------------- Overview
function Overview({ balance, summary, setTab }) {
  const navigate = useNavigate();
  const { user } = useSession();
  const [recent, setRecent] = useState(null);

  useEffect(() => {
    if (!user) return;
    supabase.from('wallet_transactions').select('*').eq('user_id', user.id)
      .order('created_at', { ascending: false }).limit(3)
      .then(({ data }) => setRecent(data || []));
  }, [user]);

  const s = summary && !summary.error ? summary : null;
  const amt = balance ?? 0;
  const [whole, paise] = amt.toFixed(2).split('.');

  return (
    <>
      <PageBar title="Wallet" back={false} right={<button className="icon-btn" aria-label="History" onClick={() => navigate('/history')}><LuHistory /></button>} />

      <section className="balance">
        <div className="overline">Total balance</div>
        <div className="amt">{balance === null ? '…' : <>₹{Number(whole).toLocaleString('en-IN')}<small>.{paise}</small></>}</div>
        {s && (
          <div className="split">
            <div><span>Deposited</span>{rupees(s.totalDeposited)}</div>
            <div><span>Played</span>{rupees(s.totalBet)}</div>
            {s.bonusReceived > 0 && <div><span>Bonus</span>{rupees(s.bonusReceived)}</div>}
          </div>
        )}
      </section>

      <div className="quick">
        <button onClick={() => setTab('deposit')}><span className="ico"><LuArrowDown /></span>Deposit</button>
        <button onClick={() => setTab('withdraw')} className={s && !s.canWithdraw ? 'lock' : ''}>
          <span className="ico">{s && !s.canWithdraw ? <LuLock /> : <LuArrowUp />}</span>Withdraw
        </button>
        <button onClick={() => navigate('/history')}><span className="ico"><LuHistory /></span>History</button>
        <button onClick={() => navigate('/refer')}><span className="ico"><LuGift /></span>Refer</button>
      </div>

      {s && <Requirements s={s} onDeposit={() => setTab('deposit')} />}

      <div className="sec"><h2>Recent</h2><Link to="/history">See all</Link></div>
      {recent === null ? <Spinner /> : recent.length === 0 ? (
        <EmptyState icon={<LuHistory />} title="No transactions yet">Add money to start playing.</EmptyState>
      ) : (
        <div className="stack" style={{ gap: 8 }}>{recent.map((tx) => <TxRow key={tx.id} tx={tx} />)}</div>
      )}
    </>
  );
}

/** "Unlock withdrawals" checklist — only shows rules the server actually enforces. */
function Requirements({ s, onDeposit }) {
  const navigate = useNavigate();
  const items = [];
  if (s.needsQualifyingDeposit) {
    items.push(
      <div className="list-row link" key="dep" onClick={onDeposit}>
        <span className="ico sm accent"><LuSparkles /></span>
        <div className="grow"><b style={{ fontSize: 13 }}>Make your first deposit</b><small>Deposit at least {rupees(RULES.minDeposit)} to unlock your {rupees(RULES.signupBonus)} welcome bonus for withdrawal</small></div>
        <LuChevronRight className="chev" />
      </div>,
    );
  }
  if (s.playThroughLeft > 0) {
    const pct = s.totalDeposited > 0 ? Math.min(100, (s.totalBet / s.totalDeposited) * 100) : 0;
    items.push(
      <div className="list-row" key="play">
        <span className="ico sm accent"><LuDices /></span>
        <div className="grow"><b style={{ fontSize: 13 }}>Play {rupees(s.playThroughLeft)} more</b><small>You must play your total deposit once before withdrawing</small>
          <div className="progress mt8"><i style={{ width: `${pct}%` }} /></div></div>
      </div>,
    );
  }
  const kycRow = (
    <div className="list-row link" key="kyc" onClick={() => navigate('/kyc')}>
      <span className={`ico sm ${s.kycStatus === 'approved' ? 'ok' : 'warn'}`}><LuShieldCheck /></span>
      <div className="grow"><b style={{ fontSize: 13 }}>KYC {s.kycStatus === 'approved' ? 'verified' : s.kycStatus === 'pending' ? 'under review' : s.kycStatus === 'rejected' ? 'rejected, resubmit' : 'not submitted'}</b><small>Aadhaar front + back · 2 min</small></div>
      <LuChevronRight className="chev" />
    </div>
  );

  if (items.length === 0) {
    return s.kycStatus === 'approved' ? null : <div className="card mt16">{kycRow}</div>;
  }
  return (
    <div className="card accent mt16">
      <div className="between"><b className="small">Unlock withdrawals</b><span className="badge warn">{items.length} step{items.length > 1 ? 's' : ''} left</span></div>
      <div className="mt8">{items}{s.kycStatus !== 'approved' && kycRow}</div>
    </div>
  );
}

// ---------------------------------------------------------------- Deposit
function Deposit({ onBack, onDone }) {
  const { user } = useSession();
  const [step, setStep] = useState(0);
  const [amount, setAmount] = useState('');
  const [upiId, setUpiId] = useState('');
  const [txnId, setTxnId] = useState('');
  const [proof, setProof] = useState(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const value = Number(amount) || 0;

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!value || !upiId.trim() || !txnId.trim()) { setError('Please fill in the UTR and the UPI ID you paid from.'); return; }
    if (value < RULES.minDeposit) { setError(`Minimum deposit is ${rupees(RULES.minDeposit)}.`); return; }
    setLoading(true);
    try {
      let proofUrl = null;
      if (proof) {
        const ext = (proof.name.split('.').pop() || 'jpg').replace(/[^a-z0-9]/gi, '').slice(0, 5);
        const { data, error: upErr } = await supabase.storage.from('deposit-proofs').upload(`${user.id}/${Date.now()}.${ext}`, proof);
        if (upErr) throw new Error('Failed to upload the screenshot.');
        proofUrl = data.path; // private bucket: admins view it through a short-lived link
      }
      const { error: insErr } = await supabase.from('deposit_requests').insert([{
        user_id: user.id, amount: value, upi_id: upiId.trim(), transaction_id: txnId.trim(), proof_url: proofUrl, status: 'pending',
      }]);
      if (insErr) throw new Error('Failed to submit deposit request.');
      const { error: txErr } = await supabase.from('wallet_transactions').insert([{
        user_id: user.id, type: 'deposit', amount: value, balance_after: null,
        description: `UTR ${txnId.trim()}`, status: 'pending',
      }]);
      if (txErr) console.error('Failed to log deposit transaction:', txErr.message);
      setDone(true);
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <div className="center" style={{ paddingTop: 30 }}>
        <span className="ico ok" style={{ width: 78, height: 78, borderRadius: 24, margin: '0 auto' }}><LuCheck size={36} /></span>
        <h1 className="h-display mt16" style={{ fontSize: 24 }}>Deposit requested</h1>
        <p className="small muted mt8" style={{ lineHeight: 1.55 }}>We're checking your payment of <b style={{ color: 'var(--text)' }}>{rupees(value)}</b>. It's usually credited within 10–30 minutes.</p>
        <button className="btn primary mt24" onClick={onBack}>Back to wallet</button>
      </div>
    );
  }

  return (
    <>
      <PageBar title="Add money" onBack={step === 0 ? onBack : () => setStep(step - 1)} />
      <MiniSteps steps={['Amount', 'Pay', 'Confirm']} current={step} />

      {step === 0 && (
        <>
          <div className="field mt20">
            <label htmlFor="dep-amt">Amount</label>
            <div className="input big-amount">
              <span className="pre">₹</span>
              <input id="dep-amt" type="number" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} placeholder="0" />
            </div>
            <span className={`hint ${amount && value < RULES.minDeposit ? 'err' : ''}`}>Minimum {rupees(RULES.minDeposit)}</span>
          </div>
          <div className="chips mt12">
            {DEPOSIT_CHIPS.map((c) => <button key={c} className={`chip ${value === c ? 'on' : ''}`} onClick={() => setAmount(String(c))}>{rupees(c)}</button>)}
          </div>
          <button className="btn primary mt24" disabled={value < RULES.minDeposit} onClick={() => setStep(1)}>Continue · {rupees(value)}</button>
        </>
      )}

      {step === 1 && (
        <>
          <div className="card mt16 center">
            <div className="between" style={{ textAlign: 'left' }}>
              <div><div className="overline">Paying</div><div className="h-display" style={{ fontSize: 28 }}>{rupees(value)}</div></div>
              <button className="btn ghost sm" onClick={() => setStep(0)}>Edit</button>
            </div>
            <div className="divider" />
            <button className="qr" onClick={() => setQrOpen(true)} aria-label="Enlarge QR code"><img src={scanner} alt="UPI QR code" /></button>
            <p className="xs muted mt8">Scan with any UPI app · tap to enlarge</p>
            <div className="copy-row mt12"><LuQrCode className="accent" /><code>{SITE.upiId}</code><CopyButton text={SITE.upiId} className="btn outline sm" /></div>
          </div>
          <div className="banner danger mt12"><LuShieldCheck /><span><b>Pay only to this UPI ID.</b> Payments to any other account can't be credited.</span></div>
          <div className="card tight raised mt12">
            <ol className="howto">
              <li><span>Pay exactly <b>{rupees(value)}</b> to the UPI ID above</span></li>
              <li><span>Copy the <b>UTR / transaction ID</b> from your UPI app</span></li>
              <li><span>Enter it on the next step</span></li>
            </ol>
          </div>
          <button className="btn primary mt16" onClick={() => setStep(2)}>I've paid · Continue</button>
          <Lightbox src={qrOpen ? scanner : null} onClose={() => setQrOpen(false)} />
        </>
      )}

      {step === 2 && (
        <form onSubmit={submit}>
          <div className="card tight mt16 between"><span className="small muted">Amount paid</span><b className="h-display">{rupees(value)}</b></div>
          <div className="field mt16">
            <label htmlFor="utr">UTR / transaction ID</label>
            <div className="input"><input id="utr" value={txnId} onChange={(e) => setTxnId(e.target.value.trim())} placeholder="e.g. 412755038893" inputMode="numeric" /></div>
            <span className="hint">The 12-digit number on your UPI app's payment receipt</span>
          </div>
          <div className="field">
            <label htmlFor="upi-from">UPI ID you paid from</label>
            <div className="input"><input id="upi-from" value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="e.g. 9876543210@ybl" /></div>
          </div>
          <div className="field">
            <span className="field-label">Screenshot <span className="faint">(optional, speeds up approval)</span></span>
            <label className={`upload-box ${proof ? 'done' : ''}`} style={{ minHeight: 74 }}>
              <input type="file" accept="image/png, image/jpeg" onChange={(e) => setProof(e.target.files?.[0] || null)} />
              <div>{proof ? <LuCheck /> : <LuUpload />}<b>{proof ? proof.name : 'Upload payment screenshot'}</b></div>
            </label>
          </div>
          {error && <div className="banner danger mt16"><span>{error}</span></div>}
          <button className="btn primary mt20" type="submit" disabled={loading}>{loading && <Spinner />}{loading ? 'Submitting…' : 'Submit deposit request'}</button>
          <p className="center xs faint mt12">Usually credited within 10–30 minutes</p>
        </form>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Withdraw
function Withdraw({ balance, summary, onBack, onDone }) {
  const [amount, setAmount] = useState('');
  const [upiId, setUpiId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  const value = Number(amount) || 0;
  const s = summary && !summary.error ? summary : null;
  const bal = balance ?? 0;

  const blocker = !s ? null
    : s.needsQualifyingDeposit ? `Deposit at least ${rupees(RULES.minDeposit)} to unlock withdrawals`
    : s.playThroughLeft > 0 ? `Play ${rupees(s.playThroughLeft)} more to unlock`
    : null;

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!value || !upiId.trim()) { setError('Enter an amount and your UPI ID.'); return; }
    if (value < RULES.minWithdrawal) { setError(`Minimum withdrawal is ${rupees(RULES.minWithdrawal)}.`); return; }
    if (value > bal) { setError('That is more than your balance.'); return; }
    setLoading(true);
    try {
      await api('/api/withdrawals', { method: 'POST', body: { amount: value, upiId: upiId.trim() } });
      setDone(value);
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <div className="center" style={{ paddingTop: 30 }}>
        <span className="ico ok" style={{ width: 78, height: 78, borderRadius: 24, margin: '0 auto' }}><LuCheck size={36} /></span>
        <h1 className="h-display mt16" style={{ fontSize: 24 }}>Withdrawal requested</h1>
        <p className="small muted mt8" style={{ lineHeight: 1.55 }}><b style={{ color: 'var(--text)' }}>{rupees(done)}</b> is on its way to {upiId}. Processed within 24 hours on business days.</p>
        <button className="btn primary mt24" onClick={onBack}>Back to wallet</button>
      </div>
    );
  }

  return (
    <>
      <PageBar title="Withdraw" onBack={onBack} />
      <div className="card">
        <div className="between">
          <div><div className="overline">Withdrawable</div><div className="h-display" style={{ fontSize: 28 }}>{rupees(bal, { decimals: true })}</div></div>
          {s && <span className={`badge ${s.kycStatus === 'approved' ? 'ok' : 'mute'}`}>{s.kycStatus === 'approved' ? <><LuCheck />KYC verified</> : 'KYC not verified'}</span>}
        </div>
        {s && s.totalDeposited > 0 && (
          <div className="mt12">
            <div className="between xs muted"><span>Play-through</span><span className="num">{rupees(Math.min(s.totalBet, s.totalDeposited))} / {rupees(s.totalDeposited)}</span></div>
            <div className={`progress mt8 ${s.playThroughLeft === 0 ? 'ok' : ''}`}><i style={{ width: `${Math.min(100, (s.totalBet / s.totalDeposited) * 100)}%` }} /></div>
          </div>
        )}
      </div>

      {s?.needsQualifyingDeposit && (
        <div className="banner accent mt12"><LuSparkles /><span>Your <b>{rupees(RULES.signupBonus)} welcome bonus</b> can be played but not withdrawn until you deposit at least {rupees(RULES.minDeposit)}.</span></div>
      )}

      <form onSubmit={submit}>
        <div className="field mt20">
          <label htmlFor="wd-amt">Amount</label>
          <div className="input big-amount">
            <span className="pre">₹</span>
            <input id="wd-amt" type="number" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} placeholder="0" />
            <button type="button" className="suf" onClick={() => setAmount(String(Math.floor(bal)))}>MAX</button>
          </div>
          <span className={`hint ${amount && (value < RULES.minWithdrawal || value > bal) ? 'err' : ''}`}>
            {value > bal ? 'More than your balance' : `Minimum ${rupees(RULES.minWithdrawal)}`}
          </span>
        </div>
        <div className="chips mt12">
          {WITHDRAW_CHIPS.map((c) => <button type="button" key={c} className={`chip ${value === c ? 'on' : ''}`} onClick={() => setAmount(String(c))} disabled={c > bal}>{rupees(c)}</button>)}
        </div>
        <div className="field mt16">
          <label htmlFor="wd-upi">Send to UPI ID</label>
          <div className="input"><LuCreditCard /><input id="wd-upi" value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="e.g. 9876543210@ybl" /></div>
        </div>

        {value >= RULES.minWithdrawal && value <= bal && (
          <div className="card tight raised mt16">
            <div className="between small"><span className="muted">You'll receive</span><b className="num">{rupees(value)}</b></div>
            <div className="between small mt8"><span className="muted">Balance after</span><b className="num">{rupees(bal - value)}</b></div>
            <div className="between small mt8"><span className="muted">Arrives</span><b>Within 24 hrs</b></div>
          </div>
        )}

        {error && <div className="banner danger mt16"><span>{error}</span></div>}
        <button className="btn primary mt16" type="submit" disabled={loading || Boolean(blocker) || !s}>
          {loading && <Spinner />}
          {loading ? 'Submitting…' : blocker || (value >= RULES.minWithdrawal ? `Withdraw ${rupees(value)}` : 'Withdraw')}
        </button>
        <p className="center xs faint mt12">Processed on business days · a small fee may apply</p>
      </form>
    </>
  );
}
