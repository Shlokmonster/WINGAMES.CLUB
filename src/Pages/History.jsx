import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { LuHistory, LuSwords, LuClock, LuX, LuCheck, LuImage } from 'react-icons/lu';

import { supabase } from '../lib/supabase';
import { useSession } from '../lib/useSession';
import { Avatar, EmptyState, Lightbox, PageBar, PageLoader } from '../Components/ui';
import TxRow from '../Components/wallet/TxRow';
import { dayLabel, formatDateTime, rupees, rupeesCompact } from '../lib/format';
import { RULES } from '../config/site';

const TX_FILTERS = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'deposit', label: 'Deposits', test: (t) => t.type === 'deposit' },
  { key: 'withdrawal', label: 'Withdraw', test: (t) => t.type === 'withdrawal' || t.type === 'withdrawal_reversal' },
  { key: 'win', label: 'Won', test: (t) => t.type === 'win' },
  { key: 'bonus', label: 'Bonus', test: (t) => ['referral', 'referral_bonus', 'signup_bonus'].includes(t.type) },
];

// status -> how the match card shows it
const MATCH_STATUS = {
  verified: { result: 'WON', tone: 'ok' },
  approved: { result: 'WON', tone: 'ok' },
  lost: { result: 'LOST', tone: 'danger' },
  pending: { badge: 'Under review', tone: 'warn', icon: LuClock },
  rejected: { badge: 'Rejected', tone: 'danger', icon: LuX },
  active: { badge: 'In progress', tone: 'accent', icon: LuClock },
  completed: { badge: 'Completed', tone: 'mute', icon: LuCheck },
  abandoned: { badge: 'Abandoned', tone: 'mute', icon: LuX },
};

function groupByDay(rows, dateKey) {
  const groups = [];
  rows.forEach((r) => {
    const label = dayLabel(r[dateKey]);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.rows.push(r);
    else groups.push({ label, rows: [r] });
  });
  return groups;
}

const History = () => {
  const [params, setParams] = useSearchParams();
  const activeTab = params.get('tab') === 'matches' ? 'matches' : 'transactions';
  const setActiveTab = (t) => setParams(t === 'matches' ? { tab: 'matches' } : {}, { replace: true });
  const { username } = useSession();
  const [transactions, setTransactions] = useState([]);
  const [matchHistory, setMatchHistory] = useState([]);
  const [, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [txFilter, setTxFilter] = useState('all');
  const [shot, setShot] = useState(null);

  useEffect(() => {
    const fetchUserAndHistory = async () => {
      setLoading(true);
      const { data: { user } } = await supabase.auth.getUser();
      setUser(user);
      if (user) {
        // Fetch from the wallet_transactions table
        const { data: txData, error: txError } = await supabase
          .from('wallet_transactions')
          .select('*')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false });
        
        if (txError) {
          console.error('Error fetching transactions:', txError);
        } else {
          setTransactions(txData || []);
        }
        
        // Fetch match verifications submitted by this user (claims of wins / past wins)
        const { data: verificationsData, error: verificationsError } = await supabase
          .from('match_verifications')
          .select(`
            id,
            room_code,
            screenshot_url,
            status,
            submitted_at,
            reviewer_notes,
            game_id,
            bet_amount
          `)
          .eq('user_id', user.id);
        
        if (verificationsError) console.error('Error fetching verifications:', verificationsError);

        // Fetch match loser confirmations submitted by this user (claims of losses / past losses)
        const { data: loserConfirmationsData, error: loserConfirmationsError } = await supabase
          .from('match_loser_confirmations')
          .select(`
            id,
            room_code,
            created_at
          `)
          .eq('user_id', user.id);

        if (loserConfirmationsError) console.error('Error fetching loser confirmations:', loserConfirmationsError);

        // Fetch all game participations (new games recorded in game_players)
        const { data: participationsData, error: participationsError } = await supabase
          .from('game_players')
          .select(`
            game_id,
            games (
              id,
              room_code,
              bet_amount,
              status,
              created_at,
              winner_id,
              game_data
            )
          `)
          .eq('user_id', user.id);

        if (participationsError) console.error('Error fetching participations:', participationsError);

        const verifications = verificationsData || [];
        const loserConfirmations = loserConfirmationsData || [];
        const participations = participationsData || [];

        // Combine all data sources to ensure backwards compatibility with older tests
        const matchMap = new Map();

        // 1. Add game players records (for new games)
        participations.forEach(part => {
          const game = part.games;
          if (!game) return;
          const key = game.room_code.trim().toUpperCase();
          
          let matchStatus = 'active';
          if (game.status === 'completed') {
            if (game.winner_id === user.id) {
              matchStatus = 'verified';
            } else if (game.winner_id) {
              matchStatus = 'lost';
            } else {
              matchStatus = 'completed';
            }
          } else if (game.status === 'abandoned') {
            matchStatus = 'abandoned';
          }

          matchMap.set(key, {
            id: game.id,
            room_code: game.room_code,
            screenshot_url: null,
            status: matchStatus,
            submitted_at: game.created_at,
            reviewer_notes: null,
            games: {
              bet_amount: game.bet_amount,
              status: game.status,
              game_data: game.game_data
            }
          });
        });

        // 2. Merge user-submitted verifications (claims of wins / past wins)
        verifications.forEach(ver => {
          const key = ver.room_code.trim().toUpperCase();
          const existing = matchMap.get(key);

          if (existing) {
            existing.screenshot_url = ver.screenshot_url;
            existing.reviewer_notes = ver.reviewer_notes;
            if (existing.status === 'active' || existing.status === 'completed') {
              existing.status = ver.status; // pending/verified/rejected
            }
          } else {
            matchMap.set(key, {
              id: ver.id,
              room_code: ver.room_code,
              screenshot_url: ver.screenshot_url,
              status: ver.status,
              submitted_at: ver.submitted_at,
              reviewer_notes: ver.reviewer_notes,
              games: {
                bet_amount: ver.bet_amount || 0,
                status: ver.status === 'verified' ? 'completed' : 'pending',
                game_data: null
              }
            });
          }
        });

        // 3. Merge user loss declarations (claims of losses / past losses)
        loserConfirmations.forEach(loser => {
          const key = loser.room_code.trim().toUpperCase();
          const existing = matchMap.get(key);

          if (existing) {
            existing.status = 'lost';
          } else {
            matchMap.set(key, {
              id: loser.id,
              room_code: loser.room_code,
              screenshot_url: null,
              status: 'lost',
              submitted_at: loser.created_at,
              reviewer_notes: null,
              games: {
                bet_amount: 0,
                status: 'completed',
                game_data: null
              }
            });
          }
        });

        const mergedMatches = Array.from(matchMap.values())
          .sort((a, b) => new Date(b.submitted_at).getTime() - new Date(a.submitted_at).getTime());

        setMatchHistory(mergedMatches);
      }
      setLoading(false);
    };
    fetchUserAndHistory();
  }, []);

  const txGroups = useMemo(() => {
    const test = TX_FILTERS.find((f) => f.key === txFilter).test;
    return groupByDay(transactions.filter(test), 'created_at');
  }, [transactions, txFilter]);

  const stats = useMemo(() => {
    const decided = matchHistory.filter((m) => ['verified', 'approved', 'lost'].includes(m.status));
    const won = decided.filter((m) => m.status !== 'lost');
    const net = decided.reduce((sum, m) => {
      const bet = Number(m.games?.bet_amount) || 0;
      return sum + (m.status === 'lost' ? -bet : bet * (RULES.prizeMultiplier - 1));
    }, 0);
    return { played: matchHistory.length, winRate: decided.length ? Math.round((won.length / decided.length) * 100) : null, net };
  }, [matchHistory]);

  const opponentOf = (match) => {
    const players = match.games?.game_data?.players;
    if (!Array.isArray(players)) return null;
    return players.map((p) => p.username).find((n) => n && n !== username) || null;
  };

  return (
    <>
      <PageBar title="History" back={false} />
      <div className="seg">
        <button className={activeTab === 'transactions' ? 'on' : ''} onClick={() => setActiveTab('transactions')}>Transactions</button>
        <button className={activeTab === 'matches' ? 'on' : ''} onClick={() => setActiveTab('matches')}>Matches</button>
      </div>

      {loading ? <PageLoader /> : activeTab === 'transactions' ? (
        <>
          <div className="tx-filters" role="tablist" aria-label="Filter transactions">
            {TX_FILTERS.map((f) => (
              <button key={f.key} role="tab" aria-selected={txFilter === f.key} className={`chip ${txFilter === f.key ? 'on' : ''}`} onClick={() => setTxFilter(f.key)}>{f.label}</button>
            ))}
          </div>
          {txGroups.length === 0 ? (
            <div className="mt16"><EmptyState icon={<LuHistory />} title="No transactions found">Deposits, battles and winnings will show up here.</EmptyState></div>
          ) : txGroups.map((g) => (
            <div key={g.label}>
              <div className="day">{g.label}</div>
              <div className="stack" style={{ gap: 8 }}>{g.rows.map((tx) => <TxRow key={tx.id} tx={tx} showBalance />)}</div>
            </div>
          ))}
        </>
      ) : (
        <>
          <div className="stat-tiles hist-stats">
            <div><b>{stats.played}</b><small>Played</small></div>
            <div><b className="text-ok">{stats.winRate === null ? '—' : `${stats.winRate}%`}</b><small>Win rate</small></div>
            <div><b className={stats.net < 0 ? 'text-danger' : 'accent'}>{stats.net < 0 ? '−' : '+'}{rupeesCompact(Math.abs(stats.net))}</b><small>Net</small></div>
          </div>
          {matchHistory.length === 0 ? (
            <div className="mt16"><EmptyState icon={<LuSwords />} title="No matches yet">Your battles and results will show up here.</EmptyState></div>
          ) : matchHistory.map((match) => {
            const st = MATCH_STATUS[match.status] || MATCH_STATUS.completed;
            const bet = Number(match.games?.bet_amount) || 0;
            const opp = opponentOf(match);
            const won = st.result === 'WON';
            const lost = st.result === 'LOST';
            const Icon = st.icon;
            return (
              <div className="match-card" key={match.id}>
                <div className="between">
                  <div className="row" style={{ minWidth: 0 }}>
                    <Avatar name={opp || match.room_code} size="sm" />
                    <div style={{ minWidth: 0 }}>
                      <b style={{ fontSize: 14 }}>{opp ? `vs ${opp}` : `Room ${match.room_code}`}</b>
                      <div className="xs muted">{formatDateTime(match.submitted_at)}</div>
                    </div>
                  </div>
                  {st.result
                    ? <span className={`res text-${st.tone}`}>{st.result}</span>
                    : <span className={`badge ${st.tone}`}>{Icon && <Icon />}{st.badge}</span>}
                </div>
                <div className="meta">
                  <div><small>Room</small><b>{match.room_code}</b></div>
                  <div><small>Entry</small><b>{bet ? rupees(bet) : '—'}</b></div>
                  <div>
                    <small>{won ? 'Credited' : lost ? 'Debited' : 'Prize'}</small>
                    <b className={won ? 'text-ok' : lost ? 'text-danger' : ''}>
                      {bet ? `${won ? '+' : lost ? '−' : ''}${rupees(won || !lost ? bet * RULES.prizeMultiplier : bet)}` : '—'}
                    </b>
                  </div>
                </div>
                {(match.reviewer_notes || match.screenshot_url) && (
                  <div className="row mt12" style={{ justifyContent: 'space-between' }}>
                    <span className="xs muted grow">{match.reviewer_notes ? `Note: ${match.reviewer_notes}` : ''}</span>
                    {match.screenshot_url && <button className="btn ghost sm" onClick={() => setShot(match.screenshot_url)}><LuImage />Screenshot</button>}
                  </div>
                )}
              </div>
            );
          })}
        </>
      )}
      <Lightbox src={shot} onClose={() => setShot(null)} />
    </>
  );
};

export default History;
