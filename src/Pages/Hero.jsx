import { useEffect, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { LuDices, LuWallet, LuSwords, LuTrophy, LuShieldCheck, LuZap, LuDownload } from 'react-icons/lu';

import snakes from '../assets/snake.png';
import poker from '../assets/poker.png';
import ludo from '../assets/ludo.png';
import rummy from '../assets/rummy.png';

import { api } from '../lib/api';
import { promptInstall } from '../lib/pwa';
import { rupeesCompact } from '../lib/format';
import { RULES } from '../config/site';

const GAMES = [
  { img: ludo, name: 'Ludo', sub: `1v1 · from ₹${RULES.minBattle}`, live: true },
  { img: snakes, name: 'Snakes & Ladders', sub: `1v1 · from ₹${RULES.minBattle}`, live: true },
  { img: poker, name: 'Poker', sub: 'Coming soon', live: false },
  { img: rummy, name: 'Rummy', sub: 'Coming soon', live: false },
];

function useLiveStats() {
  const [stats, setStats] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => api('/api/stats', { auth: false })
      .then((s) => { if (alive) setStats(s); })
      .catch(() => { /* hide the strip if the backend is unreachable */ });
    load();
    const t = setInterval(load, 30000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return stats;
}

export default function Hero() {
  const navigate = useNavigate();
  const stats = useLiveStats();

  return (
    <>
      <section className="hero-card">
        {stats?.online > 0 && (
          <span className="badge accent"><span className="pulse" />{stats.online} players online</span>
        )}
        <h2 className="mt12">Play Ludo.<br /><em>Win real cash.</em></h2>
        <p>Challenge real players from ₹{RULES.minBattle}. Winner takes {RULES.prizeMultiplier}× the entry fee.</p>
        <button className="btn primary auto" onClick={() => navigate('/playgames')}>
          <LuDices />Play now
        </button>
        <img src={ludo} alt="" />
      </section>

      {stats && (
        <div className="stat-tiles mt12">
          <div><b>{stats.openBattles}</b><small>Open battles</small></div>
          <div><b>{stats.liveBattles}</b><small>Live now</small></div>
          <div><b className="accent">{rupeesCompact(stats.wonToday)}</b><small>Won today</small></div>
        </div>
      )}

      <div className="sec"><h2>Games</h2></div>
      <div className="games">
        {GAMES.map((g) => (
          <button
            key={g.name}
            className={`game ${g.live ? '' : 'soon'}`}
            disabled={!g.live}
            onClick={() => navigate('/playgames')}
          >
            <span className={`tag badge ${g.live ? 'ok' : 'mute'}`}>
              {g.live && <span className="pulse" />}{g.live ? 'Live' : 'Coming soon'}
            </span>
            <span className="art" style={{ backgroundImage: `url(${g.img})` }} />
            <span className="meta"><b>{g.name}</b><small>{g.sub}</small></span>
          </button>
        ))}
      </div>

      <div className="sec"><h2>How it works</h2></div>
      <div className="card tight">
        <div className="how">
          <div><span className="ico accent"><LuWallet /></span><small>Add money</small></div>
          <div><span className="ico accent"><LuSwords /></span><small>Set or join a battle</small></div>
          <div><span className="ico accent"><LuDices /></span><small>Play in Ludo King</small></div>
          <div><span className="ico ok"><LuTrophy /></span><small>Upload the result &amp; get paid</small></div>
        </div>
      </div>

      <div className="trust mt12">
        <div><span className="ico sm ok"><LuShieldCheck /></span>Every result checked by our team</div>
        <div><span className="ico sm info"><LuZap /></span>Withdrawals within 24 hrs</div>
      </div>

      <button className="btn ghost mt12" onClick={promptInstall}><LuDownload />Install the app</button>
      <p className="center xs faint mt12">
        <Link to="/aboutus">About us</Link> · <Link to="/support">Support</Link> · 18+ only
      </p>
    </>
  );
}
