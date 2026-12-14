import { Link, useNavigate } from 'react-router-dom';
import { LuPlus } from 'react-icons/lu';
import { useSession } from '../../lib/useSession';
import { rupees } from '../../lib/format';
import { LogoMark } from '../ui';

export default function TopBar() {
  const { user, balance } = useSession();
  const navigate = useNavigate();

  return (
    <header className="topbar">
      <Link to="/" className="logo" aria-label="WinGames home">
        <LogoMark />
        <span>WIN<em>GAMES</em></span>
      </Link>
      <span className="sp" />
      {user ? (
        <button className="wallet-chip" onClick={() => navigate('/wallet')} aria-label="Wallet balance">
          <div><small>FUNDS</small>{balance === null ? '₹…' : rupees(balance)}</div>
          <span className="plus"><LuPlus strokeWidth={3} /></span>
        </button>
      ) : (
        <button className="btn primary sm" onClick={() => navigate('/auth')}>Sign in</button>
      )}
    </header>
  );
}
