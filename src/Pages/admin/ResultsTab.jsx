import { useState } from 'react';
import { LuTrophy, LuUndo2, LuImageOff, LuSwords, LuTriangleAlert } from 'react-icons/lu';

import { api } from '../../lib/api';
import { Avatar, EmptyState, Lightbox, PageLoader } from '../../Components/ui';
import { rupees, formatDateTime, timeAgo } from '../../lib/format';
import { useAdminList, useAction, phoneLabel } from './adminHooks';
import { ConfirmSheet, StatusSeg } from './shared';

const STATE_TONE = { disputed: 'danger', agreed: 'ok', one_report: 'warn', one_lost: 'warn', both_lost: 'info', waiting: 'mute', paid: 'ok', refunded: 'info' };
const REPORT = { won: ['ok', 'Says won'], lost: ['mute', 'Says lost'] };

function PlayerReport({ p, game, onZoom }) {
  const isWinner = game.winnerId === p.userId;
  const [tone, label] = REPORT[p.report] || ['mute', 'No report'];
  return (
    <div className="adm-player">
      <div className="row">
        <Avatar name={p.username || '?'} size="sm" />
        <div className="grow" style={{ minWidth: 0 }}>
          <b className="small adm-name">{p.username || 'Player'}{isWinner && <LuTrophy className="text-ok" style={{ marginLeft: 6, verticalAlign: -2 }} />}</b>
          <div className="xs muted adm-phone">{phoneLabel(p.phone)}</div>
        </div>
      </div>
      <span className={`badge ${tone} mt8`}>{label}</span>
      {p.report === 'won' && (
        p.screenshotUrl ? (
          <button className="adm-thumb mt8" onClick={() => onZoom(p.screenshotUrl)} aria-label={`Open ${p.username}'s screenshot`}>
            <img src={p.screenshotUrl} alt={`${p.username}'s screenshot`} loading="lazy" />
          </button>
        ) : <div className="adm-thumb empty mt8"><LuImageOff /><small>Screenshot missing</small></div>
      )}
      {p.reportedAt && <div className="xs faint mt4">Reported {timeAgo(p.reportedAt)}</div>}
    </div>
  );
}

export default function ResultsTab({ onChanged }) {
  const [view, setView] = useState('open');
  const [games, reload] = useAdminList(`/api/admin/results?view=${view}`, 'games');
  const [zoom, setZoom] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [, run] = useAction(() => { reload(); onChanged?.(); });

  const payWinner = (game, p) => setConfirm({
    title: `Pay ${p.username}?`,
    body: <>{p.username} gets <b className="text-ok">{rupees(game.prize)}</b> for room <b>{game.roomCode}</b>. {game.state === 'disputed' && 'Both players claimed this win, so check both screenshots first. '}This can't be undone.</>,
    cta: `Pay ${rupees(game.prize)} to ${p.username}`,
    tone: 'ok',
    note: 'optional',
    notePlaceholder: 'e.g. Screenshot shows TESTING1 finishing first',
    onConfirm: (note) => run(game.id, () => api(`/api/admin/results/${game.id}/winner`, { method: 'POST', body: { winnerId: p.userId, note } }), `${rupees(game.prize)} paid to ${p.username}`).then(Boolean),
  });

  const refund = (game) => setConfirm({
    title: 'Refund both players?',
    body: <>Each player gets their <b>{rupees(game.betAmount)}</b> entry fee back and nobody wins room <b>{game.roomCode}</b>. This can't be undone.</>,
    cta: `Refund ${rupees(game.betAmount)} each`,
    tone: 'danger',
    note: 'optional',
    notePlaceholder: 'e.g. Game was never played',
    onConfirm: (note) => run(game.id, () => api(`/api/admin/results/${game.id}/refund`, { method: 'POST', body: { note } }), 'Both players refunded').then(Boolean),
  });

  return (
    <>
      <StatusSeg value={view} onChange={setView} options={[['open', 'Needs decision'], ['waiting', 'No reports'], ['done', 'Settled']]} />
      {view === 'open' && <p className="xs muted mt8">Nobody is paid until you decide. Disputes are shown first.</p>}
      {view === 'waiting' && <p className="xs muted mt8">Games that started but neither player has reported yet.</p>}

      {games === null ? <PageLoader /> : games.length === 0 ? (
        <div className="mt16"><EmptyState icon={<LuSwords />} title={view === 'done' ? 'Nothing settled yet' : 'All clear'}>{view === 'open' ? 'No results are waiting for a decision.' : null}</EmptyState></div>
      ) : games.map((g) => (
        <div className={`card mt12 ${g.state === 'disputed' ? 'adm-disputed' : ''}`} key={g.id}>
          <div className="between">
            <div>
              <b>Room {g.roomCode}</b>
              <div className="xs muted">{rupees(g.betAmount)} each · prize {rupees(g.prize)} · {formatDateTime(g.createdAt)}</div>
            </div>
            <span className={`badge ${STATE_TONE[g.state]}`}>{g.state === 'disputed' && <LuTriangleAlert />}{g.stateLabel}</span>
          </div>

          <div className="adm-players mt12">
            {g.players.map((p) => <PlayerReport key={p.userId} p={p} game={g} onZoom={setZoom} />)}
          </div>

          {g.decisionNote && <p className="xs muted mt8">Note: {g.decisionNote}</p>}
          {g.decidedAt && <p className="xs faint mt4">Settled {formatDateTime(g.decidedAt)}</p>}

          {view !== 'done' && (
            <>
              <div className="btn-row mt12">
                {g.players.map((p) => (
                  <button key={p.userId} className={`btn sm ${p.report === 'won' ? 'ok' : 'ghost'}`} style={{ width: '100%' }} onClick={() => payWinner(g, p)}>
                    <LuTrophy />{p.username} won
                  </button>
                ))}
              </div>
              <button className="btn danger subtle sm mt8" onClick={() => refund(g)}><LuUndo2 />Refund both</button>
            </>
          )}
        </div>
      ))}

      <Lightbox src={zoom} onClose={() => setZoom(null)} />
      <ConfirmSheet confirm={confirm} onClose={() => setConfirm(null)} />
    </>
  );
}

