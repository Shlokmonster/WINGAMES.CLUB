import { useEffect, useState } from 'react';
import { LuX } from 'react-icons/lu';
import { Avatar, Spinner } from '../ui';
import { rupees, timeAgo, avatarColor, initial } from '../../lib/format';

function useTick(ms = 15000) {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(t); }, [ms]);
}

export function BattleRow({ battle, mine, joining, disabled, onJoin, onDelete }) {
  useTick();
  const name = battle.creator?.username || 'Unknown';
  return (
    <div className={`battle ${mine ? 'mine' : ''}`}>
      <Avatar name={mine ? 'You' : name} online={!mine} />
      <div className="who">
        <b>{mine ? 'You' : name}{mine && <span className="badge accent">Your battle</span>}</b>
        <small>
          {mine
            ? `Waiting for an opponent · ${timeAgo(battle.createdAt)}`
            : battle.comment ? `“${battle.comment}”` : `Posted ${timeAgo(battle.createdAt)}`}
        </small>
      </div>
      <div className="stake">
        <b>{rupees(battle.entryFee)}</b>
        <small>Win {rupees(battle.prize)}</small>
      </div>
      {mine ? (
        <button className="icon-btn danger" onClick={onDelete} aria-label="Delete your battle"><LuX /></button>
      ) : (
        <button className="btn primary" onClick={onJoin} disabled={disabled}>
          {joining ? <Spinner /> : 'Join'}
        </button>
      )}
    </div>
  );
}

export function LiveRow({ battle }) {
  const a = battle.creator?.username || '';
  const b = battle.opponent?.username || '';
  return (
    <div className="live">
      <div className="pair">
        <span className={`av sm ${avatarColor(a)}`}>{initial(a)}</span>
        <span className={`av sm ${avatarColor(b)}`}>{initial(b)}</span>
      </div>
      <div className="names">
        {a} vs {b}
        <small>Match #{(battle.id || '').slice(0, 4).toUpperCase()}</small>
      </div>
      <span className="amt">{rupees(battle.entryFee)}</span>
    </div>
  );
}
