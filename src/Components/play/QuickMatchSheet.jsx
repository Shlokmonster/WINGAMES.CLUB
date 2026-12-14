import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LuZap, LuSearch } from 'react-icons/lu';
import { Sheet } from '../ui';
import { rupees } from '../../lib/format';
import { RULES, STAKES } from '../../config/site';

function useElapsed(active) {
  const [s, setS] = useState(0);
  useEffect(() => {
    if (!active) { setS(0); return undefined; }
    const t = setInterval(() => setS((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [active]);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export default function QuickMatchSheet({ open, stake, onStake, balance, queueing, connected, onStart, onLeave, onClose }) {
  const navigate = useNavigate();
  const elapsed = useElapsed(queueing);
  const short = balance !== null && stake > balance;

  return (
    <Sheet open={open} onClose={onClose} label="Quick match">
      {queueing ? (
        <div className="center" style={{ padding: '8px 0 4px' }}>
          <div className="radar"><span /><span /><LuSearch /></div>
          <h2 className="mt16">Finding an opponent…</h2>
          <p className="small muted mt8">Matching you with a player at <b className="accent">{rupees(stake)}</b>. Keep this screen open.</p>
          <p className="h-display mt12 num" style={{ fontSize: 22 }}>{elapsed}</p>
          <button className="btn ghost mt16" onClick={onLeave}>Stop searching</button>
        </div>
      ) : (
        <>
          <div className="row">
            <span className="ico accent"><LuZap /></span>
            <div className="grow">
              <h2>Quick match</h2>
              <small className="muted">We pair you with the next player at the same stake.</small>
            </div>
          </div>

          <p className="overline mt20" style={{ marginBottom: 10 }}>Stake</p>
          <div className="stake-grid">
            {STAKES.map((s) => (
              <button key={s} className={`chip ${stake === s ? 'on' : ''}`} onClick={() => onStake(s)} disabled={balance !== null && s > balance}>
                {rupees(s)}
              </button>
            ))}
          </div>

          <div className="card tight raised mt16">
            <div className="between small"><span className="muted">Entry fee</span><b className="num">{rupees(stake)}</b></div>
            <div className="between small mt8"><span className="muted">Winner gets</span><b className="num text-ok">{rupees(stake * RULES.prizeMultiplier)}</b></div>
            <div className="between small mt8"><span className="muted">Your balance</span><b className="num">{balance === null ? '…' : rupees(balance)}</b></div>
          </div>

          {short ? (
            <button className="btn primary mt16" onClick={() => navigate('/wallet?tab=deposit')}>Add money to play</button>
          ) : (
            <button className="btn primary mt16" onClick={onStart} disabled={!connected}>
              <LuZap />{connected ? `Find a match · ${rupees(stake)}` : 'Connecting…'}
            </button>
          )}
          <button className="btn text mt8" onClick={onClose}>Browse open battles instead</button>
        </>
      )}
    </Sheet>
  );
}
