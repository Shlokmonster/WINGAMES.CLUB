import { useEffect, useState } from 'react';
import { LuCheck, LuSend, LuWifiOff, LuRefreshCw, LuInfo, LuClipboardPaste } from 'react-icons/lu';
import { Avatar, CopyButton } from '../ui';
import { rupees } from '../../lib/format';
import { RULES } from '../../config/site';

const STEPS = ['Matched', 'Room code', 'Ready', 'Result'];

function Stepper({ current }) {
  return (
    <>
      <div className="stepper">
        {STEPS.map((s, i) => <i key={s} className={i < current ? 'done' : i === current ? 'now' : ''} />)}
      </div>
      <div className="steps-l">
        {STEPS.map((s, i) => <span key={s} className={i === current ? 'on' : ''}>{s}</span>)}
      </div>
    </>
  );
}

function TimerRing({ seconds, total, size = 84 }) {
  const pct = Math.max(0, Math.min(1, seconds / total)) * 100;
  const mm = Math.floor(seconds / 60);
  const ss = String(seconds % 60).padStart(2, '0');
  return (
    <div className="timer" style={{ width: size, height: size, '--pct': `${pct}%` }} role="timer" aria-label={`${seconds} seconds left`}>
      <span style={{ fontSize: size < 80 ? 18 : 22 }}>{mm}:{ss}<small>LEFT</small></span>
    </div>
  );
}

/** Seconds until an ISO/ms deadline, ticking every second. */
function useCountdown(deadline) {
  const calc = () => (deadline ? Math.max(0, Math.ceil((new Date(deadline).getTime() - Date.now()) / 1000)) : null);
  const [left, setLeft] = useState(calc);
  useEffect(() => {
    setLeft(calc());
    if (!deadline) return undefined;
    const t = setInterval(() => setLeft(calc()), 1000);
    return () => clearInterval(t);
  }, [deadline]); // eslint-disable-line react-hooks/exhaustive-deps
  return left;
}

export default function MatchRoom({
  gameRoom, username, roomCode, onRoomCode, isReady, opponentReady, timer, matchStatus,
  isReconnecting, opponentDisconnectedInfo, onShareCode, onReady, onCancel,
}) {
  const opponent = gameRoom.opponent?.username || 'Opponent';
  const isCodeCreator = Boolean(gameRoom.isRoomCodeCreator);
  const codeShared = Boolean(gameRoom.codeShared);
  const bothReady = isReady && opponentReady;
  const code = (roomCode || gameRoom.roomCode || '').toUpperCase();
  const stake = Number(gameRoom.betAmount) || 0;
  const prize = stake * RULES.prizeMultiplier;
  const opponentOffline = Boolean(opponentDisconnectedInfo);
  const reconnectLeft = useCountdown(opponentDisconnectedInfo?.reconnectDeadline);
  const step = bothReady ? 3 : codeShared ? 2 : 1;
  const trimmed = (roomCode || '').trim();
  const codeValid = trimmed.length >= 4 && trimmed.length <= 8;

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      onRoomCode(text.replace(/\s/g, '').slice(0, 8).toUpperCase());
    } catch { /* clipboard permission denied — user can type */ }
  };

  const header = (title) => (
    <div className="pagebar">
      <h1>{title}</h1>
      {gameRoom.battleId && <span className="badge mute">#{String(gameRoom.battleId).slice(0, 4).toUpperCase()}</span>}
    </div>
  );

  const versus = (
    <div className="card" style={{ padding: '4px 12px 12px' }}>
      <div className="versus">
        <div className="p">
          <Avatar name={username || 'You'} size="lg" />
          <b>You</b>
          <small>{isCodeCreator ? 'Creates room' : 'Joins room'}</small>
        </div>
        <div className="vs">VS</div>
        <div className="p">
          <Avatar name={opponent} size="lg" online={!opponentOffline} offline={opponentOffline} />
          <b>{opponent}</b>
          <small>{opponentOffline ? 'Offline' : isCodeCreator ? 'Online' : codeShared ? 'Online' : 'Creating room…'}</small>
        </div>
      </div>
      <div className="pot">
        <span className="badge accent">Entry {rupees(stake)}</span>
        <span className="badge ok">Prize {rupees(prize)}</span>
      </div>
    </div>
  );

  const banners = (
    <>
      {isReconnecting && (
        <div className="banner info mt12"><LuRefreshCw /><span>Reconnecting to your room…</span></div>
      )}
      {opponentOffline && (
        <>
          <div className="banner warn mt12" style={{ alignItems: 'center' }}>
            <LuWifiOff />
            <span className="grow"><b>{opponentDisconnectedInfo.username || opponent} lost connection</b><br />Holding the room for them…</span>
            {reconnectLeft !== null && <b className="h-display text-warn" style={{ fontSize: 22 }}>0:{String(reconnectLeft).padStart(2, '0')}</b>}
          </div>
          {reconnectLeft !== null && (
            <div className="progress warn mt8"><i style={{ width: `${(reconnectLeft / RULES.reconnectSeconds) * 100}%` }} /></div>
          )}
        </>
      )}
    </>
  );

  const cancel = (
    <button className="btn danger subtle mt8" onClick={onCancel}>Cancel match</button>
  );

  let body;
  if (bothReady) {
    body = (
      <div className="center game-on">
        <span className="badge ok"><span className="pulse" />Both players ready</span>
        <div className="versus" style={{ padding: '26px 0 18px' }}>
          <div className="p"><Avatar name={username || 'You'} size="xl" /><b>You</b><small className="text-ok">✓ Ready</small></div>
          <div className="vs" style={{ fontSize: 36 }}>VS</div>
          <div className="p"><Avatar name={opponent} size="xl" /><b>{opponent}</b><small className="text-ok">✓ Ready</small></div>
        </div>
        <div className="overline">Playing for</div>
        <div className="h-display accent" style={{ fontSize: 48, lineHeight: 1.1 }}>{rupees(prize)}</div>
        <p className="small muted mt8">{rupees(stake)} deducted from each player</p>
        <div className="card tight mt20" style={{ textAlign: 'left' }}>
          <div className="between small"><span className="muted">Room code</span><b className="h-display accent" style={{ letterSpacing: 3, fontSize: 17 }}>{code}</b></div>
        </div>
        <p className="small muted mt16">Taking you to the result screen… Play in Ludo King, then report who won.</p>
      </div>
    );
  } else if (!codeShared && isCodeCreator) {
    body = (
      <>
        {versus}
        <div className="card mt12">
          <div className="row" style={{ gap: 14 }}>
            <TimerRing seconds={timer} total={RULES.roomCodeSeconds} size={70} />
            <ol className="howto grow">
              <li><span>Open <b>Ludo King</b> → Play with Friends</span></li>
              <li><span>Create a room and copy its <b>code</b></span></li>
              <li><span>Enter it below and tap Share</span></li>
            </ol>
          </div>
        </div>
        <div className="field mt16">
          <label htmlFor="room-code">Ludo King room code</label>
          <div className="input code-input">
            <input
              id="room-code"
              value={roomCode}
              onChange={(e) => onRoomCode(e.target.value.replace(/\s/g, '').toUpperCase())}
              placeholder="ROOM CODE"
              maxLength={8}
              autoComplete="off"
              inputMode="text"
            />
            <button type="button" className="btn ghost sm" onClick={paste}><LuClipboardPaste />Paste</button>
          </div>
          <span className="hint">4–8 characters, exactly as shown in Ludo King</span>
        </div>
        <button className="btn primary mt16" onClick={onShareCode} disabled={!codeValid}>
          Share code with {opponent}<LuSend />
        </button>
        {cancel}
      </>
    );
  } else if (!codeShared) {
    body = (
      <>
        {versus}
        <div className="card mt12 center" style={{ padding: '24px 16px' }}>
          <TimerRing seconds={timer} total={RULES.roomCodeSeconds} />
          <b className="h-display mt16" style={{ display: 'block', fontSize: 17 }}>Waiting for the room code</b>
          <p className="small muted mt8" style={{ lineHeight: 1.5 }}>
            {opponent} is creating a room in Ludo King. The code will appear here automatically. Keep this screen open.
          </p>
          <div className="dots mt16"><i /><i /><i /></div>
        </div>
        <div className="banner info mt12"><LuInfo /><span>If no code arrives in {RULES.roomCodeSeconds / 60} minutes, the match is cancelled and <b>nothing is deducted</b>.</span></div>
        {cancel}
      </>
    );
  } else {
    body = (
      <>
        <div className="code-big">
          <div className="overline">Ludo King room code</div>
          <b>{code}</b>
          <CopyButton text={code} label="Copy code" className="btn ghost sm" />
        </div>

        <div className="ready-row mt16">
          <div className={opponentReady ? 'yes' : ''} style={opponentOffline ? { opacity: 0.6 } : undefined}>
            <Avatar name={opponent} size="sm" />
            <div><b>{opponent}</b><small>{opponentOffline ? 'Offline' : opponentReady ? '✓ Ready' : 'Not ready'}</small></div>
          </div>
          <div className={isReady ? 'yes' : ''}>
            <Avatar name={username || 'You'} size="sm" />
            <div><b>You</b><small>{isReady ? '✓ Ready' : 'Not ready'}</small></div>
          </div>
        </div>

        <div className="card tight raised mt12">
          <ol className="howto">
            <li><span>Join room <b>{code}</b> in Ludo King</span></li>
            <li><span>Come back and tap <b>I'm ready</b></span></li>
            <li><span>{rupees(stake)} is deducted from each player once both are ready</span></li>
          </ol>
        </div>

        {matchStatus && <p className="xs muted center mt12">{matchStatus}</p>}

        {isReady ? (
          <button className="btn ghost lg mt16" disabled><LuCheck />Waiting for {opponent}…</button>
        ) : (
          <button className="btn primary lg mt16" onClick={onReady}><LuCheck />I'm ready</button>
        )}
        {cancel}
      </>
    );
  }

  return (
    <div className="takeover" role="dialog" aria-modal="true" aria-label="Match room">
      <div className="takeover-inner">
        {header(bothReady ? 'Game on' : codeShared ? 'Get ready' : 'Match found')}
        <Stepper current={step} />
        {banners}
        <div className="mt16">{body}</div>
      </div>
    </div>
  );
}
