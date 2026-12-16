import { LuTrophy, LuSwords, LuArrowDown, LuArrowUp, LuGift, LuRefreshCw, LuSettings2, LuSparkles } from 'react-icons/lu';
import { rupees, formatTime } from '../../lib/format';

// Readable labels, icons and money direction for each wallet_transactions.type
const TX_TYPES = {
  deposit: { label: 'Deposit · UPI', icon: LuArrowDown, tone: 'info', sign: '+' },
  withdrawal: { label: 'Withdrawal', icon: LuArrowUp, tone: 'danger', sign: '−' },
  win: { label: 'Battle won', icon: LuTrophy, tone: 'ok', sign: '+' },
  bet: { label: 'Battle entry', icon: LuSwords, tone: 'mute', sign: '−' },
  referral: { label: 'Referral bonus', icon: LuGift, tone: 'accent', sign: '+' },
  referral_bonus: { label: 'Referral bonus', icon: LuGift, tone: 'accent', sign: '+' },
  signup_bonus: { label: 'Welcome bonus', icon: LuSparkles, tone: 'accent', sign: '+' },
  withdrawal_reversal: { label: 'Withdrawal reversed', icon: LuRefreshCw, tone: 'info', sign: '+' },
  refund: { label: 'Entry refunded', icon: LuRefreshCw, tone: 'info', sign: '+' },
  admin_adjust: { label: 'Adjustment by support', icon: LuSettings2, tone: 'mute', sign: '' },
};

const STATUS_TONE = { approved: 'ok', completed: 'ok', rejected: 'danger', failed: 'danger', pending: 'warn' };

function txMeta(type) {
  return TX_TYPES[type] || { label: (type || 'Transaction').replace(/_/g, ' '), icon: LuSettings2, tone: 'mute', sign: '' };
}

export default function TxRow({ tx, showBalance = false }) {
  const meta = txMeta(tx.type);
  const Icon = meta.icon;
  const status = (tx.status || 'completed').toLowerCase();
  const tone = STATUS_TONE[status] || 'warn';
  const sign = meta.sign || (Number(tx.amount) < 0 ? '−' : '+');
  const sub = [tx.description, showBalance && tx.balance_after != null ? `Bal ${rupees(tx.balance_after)}` : null]
    .filter(Boolean).join(' · ');

  return (
    <div className="tx">
      <span className={`ico ${meta.tone}`}><Icon /></span>
      <div className="grow">
        <b>{meta.label}</b>
        <small>{sub || formatTime(tx.created_at)}</small>
      </div>
      <div className="amt">
        <b className={sign === '+' ? 'plus' : ''}>{sign}{rupees(Math.abs(Number(tx.amount) || 0))}</b>
        <small className={`text-${tone === 'ok' ? 'ok' : tone === 'danger' ? 'danger' : 'warn'}`}>
          {status === 'completed' ? formatTime(tx.created_at) : `● ${status[0].toUpperCase()}${status.slice(1)}`}
        </small>
      </div>
    </div>
  );
}
