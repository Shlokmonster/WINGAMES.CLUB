import { useState } from 'react';
import { LuMessageCircle } from 'react-icons/lu';
import { Spinner } from '../ui';
import { rupees } from '../../lib/format';
import { RULES, STAKES } from '../../config/site';

const CONN = {
  connected: { cls: 'ok', label: 'Connected' },
  connecting: { cls: 'mute', label: 'Connecting…' },
  reconnecting: { cls: 'warn', label: 'Reconnecting…' },
  offline: { cls: 'danger', label: 'Offline' },
};

export default function CreateBattleCard({
  amount, onAmount, comment, onComment, balance, connState, creating, hasOpenBattle, onCreate,
}) {
  const [showComment, setShowComment] = useState(Boolean(comment));
  const value = Number(amount) || 0;
  const conn = CONN[connState] || CONN.connecting;
  const tooLow = amount !== '' && value < RULES.minBattle;
  const tooHigh = balance !== null && value > balance;

  return (
    <section className="card glow-accent create">
      <div className="between">
        <div>
          <div className="overline">Create a battle</div>
          <div className="h-display" style={{ fontSize: 19, marginTop: 2 }}>Set your stake</div>
        </div>
        <span className={`badge ${conn.cls}`}><span className="pulse" />{conn.label}</span>
      </div>

      <form className="stake-input mt12" onSubmit={(e) => { e.preventDefault(); onCreate(); }}>
        <span className="cur">₹</span>
        <input
          type="number"
          inputMode="numeric"
          min={RULES.minBattle}
          placeholder="Amount"
          value={amount}
          onChange={(e) => onAmount(e.target.value.replace(/\D/g, ''))}
          disabled={creating}
          aria-label="Stake amount in rupees"
        />
        <button type="submit" className="btn primary auto" disabled={creating || !amount || tooLow || connState !== 'connected'}>
          {creating ? <Spinner /> : 'Set'}
        </button>
      </form>

      <div className="chips scroll mt12">
        {STAKES.map((s) => (
          <button key={s} type="button" className={`chip ${value === s ? 'on' : ''}`} onClick={() => onAmount(String(s))} disabled={creating}>
            {rupees(s)}
          </button>
        ))}
        <button type="button" className={`chip ${showComment ? 'on' : ''}`} onClick={() => setShowComment((v) => !v)}>
          <LuMessageCircle size={13} />Note
        </button>
      </div>

      {showComment && (
        <div className="input mt12" style={{ height: 44 }}>
          <input value={comment} onChange={(e) => onComment(e.target.value)} placeholder='Add a note, e.g. "Quick game, no timepass"' maxLength={60} disabled={creating} />
        </div>
      )}

      <div className="prize-line">
        <span className={tooLow || tooHigh ? 'text-danger' : ''}>
          {tooLow ? `Minimum ₹${RULES.minBattle}` : tooHigh ? 'More than your balance' : `Min ₹${RULES.minBattle} · balance ${balance === null ? '…' : rupees(balance)}`}
        </span>
        {value >= RULES.minBattle && <span>Winner gets <b>{rupees(value * RULES.prizeMultiplier)}</b></span>}
      </div>
      {hasOpenBattle && <p className="xs muted mt8">You already have an open battle. It's pinned below.</p>}
    </section>
  );
}
