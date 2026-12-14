import { LuInfo } from 'react-icons/lu';
import { Avatar, Sheet, Spinner } from '../ui';
import { rupees } from '../../lib/format';

export default function JoinBattleSheet({ battle, username, balance, joining, onConfirm, onClose }) {
  const short = battle && balance !== null && balance < battle.entryFee;
  return (
    <Sheet open={Boolean(battle)} onClose={onClose} label="Join battle">
      {battle && (
        <>
          <div className="center">
            <div className="overline">Join battle</div>
            <div className="versus" style={{ padding: '12px 0 6px' }}>
              <div className="p"><Avatar name={username || 'You'} size="lg" /><b>You</b><small>{balance === null ? '…' : rupees(balance)} balance</small></div>
              <div className="vs">VS</div>
              <div className="p"><Avatar name={battle.creator?.username} size="lg" online /><b>{battle.creator?.username}</b><small>Waiting</small></div>
            </div>
          </div>
          <div className="card tight raised">
            <div className="between small"><span className="muted">Entry fee</span><b className="num">{rupees(battle.entryFee)}</b></div>
            <div className="between small mt8"><span className="muted">Prize if you win</span><b className="num text-ok">{rupees(battle.prize)}</b></div>
            <div className="divider" style={{ margin: '10px 0' }} />
            <div className="between xs muted"><span>Deducted only when both players are ready</span><LuInfo size={14} /></div>
          </div>
          {short && <div className="banner danger mt12"><span>You need {rupees(battle.entryFee - balance)} more to join this battle.</span></div>}
          <button className="btn primary mt16" onClick={onConfirm} disabled={joining || short}>
            {joining ? <Spinner /> : null}{joining ? 'Joining…' : `Confirm & join · ${rupees(battle.entryFee)}`}
          </button>
          <button className="btn text mt8" onClick={onClose} disabled={joining}>Not now</button>
        </>
      )}
    </Sheet>
  );
}
