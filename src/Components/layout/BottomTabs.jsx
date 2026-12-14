import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { LuHouse, LuSwords, LuDices, LuWallet, LuUser } from 'react-icons/lu';

// Which tab lights up for routes that aren't tabs themselves.
const TAB_FOR = {
  '/history': '/wallet',
  '/match-verification': '/playgames',
  '/kyc': '/profile',
  '/refer': '/profile',
  '/share': '/profile',
  '/support': '/profile',
  '/aboutus': '/profile',
};

// The Play button opens the quick-match sheet inside the lobby, which owns the
// matchmaking socket and the match flow.
export default function BottomTabs() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const active = TAB_FOR[pathname] || pathname;
  const cls = (to) => (active === to ? 'on' : '');

  return (
    <nav className="tabs" aria-label="Main">
      <NavLink to="/" className={cls('/')}><LuHouse />Home</NavLink>
      <NavLink to="/playgames" className={cls('/playgames')}><LuSwords />Lobby</NavLink>
      <button className="play" onClick={() => navigate('/playgames?quick=1')} aria-label="Quick match">
        <span className="fab"><LuDices strokeWidth={2.2} /></span>Play
      </button>
      <NavLink to="/wallet" className={cls('/wallet')}><LuWallet />Wallet</NavLink>
      <NavLink to="/profile" className={cls('/profile')}><LuUser />Account</NavLink>
    </nav>
  );
}
