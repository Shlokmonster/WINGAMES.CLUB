import { PageBar, BrandLogo } from '../Components/ui';
import { SITE } from '../config/site';

const GAMES = ['Ludo', 'Snakes & Ladders', 'Chess', '8 Ball Pool', 'Carrom', 'Tic Tac Toe', 'Archery', 'Quiz', 'Chinese Checkers'];
const GENRES = ['Arcade', 'Action', 'Adventure', 'Sports & Racing', 'Strategy', 'Puzzle & Logic'];

export default function AboutUs() {
  return (
    <>
      <PageBar title="About us" />
      <section className="hero-card" style={{ padding: 18 }}>
        <BrandLogo size={132} className="about-logo" />
        <p style={{ maxWidth: 'none', margin: '10px 0 0' }}>
          <b style={{ color: 'var(--text)' }}>{SITE.name}</b> is a real-money skill-gaming platform for India, proudly owned and operated by RK Company.
        </p>
      </section>

      <div className="prose">
        <h3>What we do</h3>
        <p>We build skill-based HTML5 and multiplayer games you can play for real cash. Winnings can be withdrawn via UPI, Paytm Wallet, Amazon Pay, bank transfer or mobile recharge. Learn more at <a className="accent" href={`https://www.${SITE.domain}`}>www.{SITE.domain}</a>.</p>

        <h3>Our games</h3>
        <div className="chips">{GAMES.map((g) => <span key={g} className="chip">{g}</span>)}</div>
        <p className="mt12">Plus single-player titles across {GENRES.join(', ')}. Fan favourites include Escape Run, Bubble Wipeout, Tower Twist, Cricket Gunda and Ludo With Friends.</p>

        <h3>Fair play</h3>
        <p>Every match result is checked by a person before payout. Fake screenshots and multiple accounts lead to a permanent ban.</p>

        <h3>Contact</h3>
        <p>Developers &amp; partners: <a className="accent" href={`mailto:${SITE.developerEmail}`}>{SITE.developerEmail}</a></p>
      </div>
    </>
  );
}
