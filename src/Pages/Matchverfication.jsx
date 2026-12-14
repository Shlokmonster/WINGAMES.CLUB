import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { LuTrophy, LuX, LuUpload, LuCheck, LuClock, LuWallet, LuHourglass, LuSwords, LuImage } from 'react-icons/lu';

import { supabase } from '../lib/supabase';
import { api } from '../lib/api';
import { useSession } from '../lib/useSession';
import { Avatar, PageBar, Spinner } from '../Components/ui';
import { rupees, formatDateTime, formatTime } from '../lib/format';

const MAX_BYTES = 5 * 1024 * 1024;

function readLastGame() {
  try { return JSON.parse(localStorage.getItem('lastGameInfo') || 'null'); } catch { return null; }
}

function Steps() {
  return (
    <>
      <div className="stepper"><i className="done" /><i className="done" /><i className="done" /><i className="now" /></div>
      <div className="steps-l"><span>Matched</span><span>Room code</span><span>Ready</span><span className="on">Result</span></div>
    </>
  );
}

/** What the player sees after reporting: under review, disputed, won, lost or refunded. */
function ResultStatus({ result, onPlay, onHistory }) {
  const { outcome, myReport, disputed, prize, betAmount, roomCode, decisionNote } = result;
  let icon = LuHourglass; let tone = 'warn'; let title; let body; let steps = null;

  if (outcome === 'won') {
    icon = LuTrophy; tone = 'ok'; title = `You won ${rupees(prize)}`;
    body = <>The admin confirmed your win in room <b style={{ color: 'var(--text)' }}>{roomCode}</b>. {rupees(prize)} has been added to your wallet.</>;
  } else if (outcome === 'lost') {
    icon = LuX; tone = 'mute'; title = 'Match settled';
    body = <>The admin confirmed your opponent won room <b style={{ color: 'var(--text)' }}>{roomCode}</b>.</>;
  } else if (outcome === 'refunded') {
    icon = LuWallet; tone = 'info'; title = `${rupees(betAmount)} refunded`;
    body = <>The admin cancelled room <b style={{ color: 'var(--text)' }}>{roomCode}</b> and returned your entry fee to your wallet.</>;
  } else if (myReport === 'lost') {
    icon = LuX; tone = 'mute'; title = 'Match closed';
    body = <>Thanks for reporting honestly. You declared a loss for room <b style={{ color: 'var(--text)' }}>{roomCode}</b>. An admin will settle the match.</>;
  } else {
    title = disputed ? 'Result disputed' : 'Result submitted';
    body = disputed
      ? <>Your opponent also says they won. An admin is checking both screenshots, and the {rupees(prize)} prize stays on hold until they decide.</>
      : <>An admin checks every result. Your <b className="text-ok">{rupees(prize)}</b> is credited as soon as it's approved.</>;
    steps = (
      <div className="card mt20" style={{ textAlign: 'left' }}>
        <div className="list-row"><span className="ico sm ok" style={{ borderRadius: '50%' }}><LuCheck /></span><div className="grow"><b>Screenshot uploaded</b><small>{formatTime(result.reportedAt)}</small></div></div>
        <div className="list-row"><span className={`ico sm ${disputed ? 'danger' : 'warn'}`} style={{ borderRadius: '50%' }}><LuClock /></span><div className="grow"><b>{disputed ? 'Both players claimed the win' : 'Being checked'}</b><small>{disputed ? 'The admin decides who won' : 'An admin is reviewing it'}</small></div><span className={`badge ${disputed ? 'danger' : 'warn'}`}>{disputed ? 'Disputed' : 'Pending'}</span></div>
        <div className="list-row" style={{ opacity: 0.45 }}><span className="ico sm mute" style={{ borderRadius: '50%' }}><LuWallet /></span><div className="grow"><b>{rupees(prize)} credited to your wallet</b><small>After approval</small></div></div>
      </div>
    );
  }
  const Icon = icon;
  return (
    <div className="center" style={{ paddingTop: 20 }}>
      <span className={`ico ${tone}`} style={{ width: 78, height: 78, borderRadius: 24, margin: '0 auto' }}><Icon size={36} /></span>
      <h1 className="h-display mt16" style={{ fontSize: 24 }}>{title}</h1>
      <p className="small muted mt8" style={{ lineHeight: 1.55, padding: '0 10px' }}>{body}</p>
      {decisionNote && <div className="banner info mt12" style={{ textAlign: 'left' }}><span><b>Admin note:</b> {decisionNote}</span></div>}
      {steps}
      <button className="btn primary mt20" onClick={onPlay}><LuSwords />Play another battle</button>
      <button className="btn ghost mt8" onClick={onHistory}>View in history</button>
    </div>
  );
}

export function MatchVerification() {
  const navigate = useNavigate();
  const { user } = useSession();
  const [lastGame] = useState(readLastGame);
  const [roomCode, setRoomCode] = useState(lastGame?.roomCode || '');
  const [outcome, setOutcome] = useState(null); // 'won' | 'lost'
  const [screenshot, setScreenshot] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [savingLoss, setSavingLoss] = useState(false);
  const [result, setResult] = useState(null); // server view of this match once reported
  const [checking, setChecking] = useState(Boolean(lastGame?.roomCode));

  const code = roomCode.trim().toUpperCase();
  const stake = Number(lastGame?.betAmount) || 0;

  // If this match was already reported (or settled), show its status instead of the form.
  useEffect(() => {
    if (!user || !lastGame?.roomCode) { setChecking(false); return; }
    api(`/api/match-results/${encodeURIComponent(lastGame.roomCode.trim().toUpperCase())}`)
      .then((r) => { if (r.myReport || r.outcome !== 'pending') setResult(r); })
      .catch(() => { /* not found yet: show the form */ })
      .finally(() => setChecking(false));
  }, [user, lastGame]);

  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const onFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast.error('Choose an image file'); return; }
    if (file.size > MAX_BYTES) { toast.error('Screenshot must be under 5 MB'); return; }
    setScreenshot(file);
    setPreviewUrl(URL.createObjectURL(file));
  };

  async function submitWin() {
    if (!user) return;
    if (code.length < 4 || code.length > 12) { toast.error('Enter the room code (4–12 characters)'); return; }
    if (!screenshot) { toast.error('Upload a screenshot of your win'); return; }
    setUploading(true);
    try {
      const ext = (screenshot.name.split('.').pop() || 'jpg').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'jpg';
      const path = `${user.id}/${code}_${Date.now()}.${ext}`;
      const { error: uploadError } = await supabase.storage.from('match-screenshots').upload(path, screenshot, { contentType: screenshot.type });
      if (uploadError) throw new Error('Failed to upload screenshot. Please try again.');
      setResult(await api('/api/match-results', { method: 'POST', body: { roomCode: code, outcome: 'won', screenshotPath: path } }));
    } catch (err) {
      toast.error(err.message || 'Failed to submit your result. Please try again.');
    } finally {
      setUploading(false);
    }
  }

  async function declareLoss() {
    if (!user || !code) { toast.error('Enter the room code first'); return; }
    setSavingLoss(true);
    try {
      setResult(await api('/api/match-results', { method: 'POST', body: { roomCode: code, outcome: 'lost' } }));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSavingLoss(false);
    }
  }

  if (checking) return <div className="page-loader"><Spinner large /></div>;

  if (result) {
    return <ResultStatus result={result} onPlay={() => navigate('/playgames')} onHistory={() => navigate('/history?tab=matches')} />;
  }

  return (
    <>
      <PageBar title="Report result" onBack={() => navigate('/playgames')} />
      <Steps />

      <div className="card tight mt16">
        {lastGame ? (
          <div className="row">
            <Avatar name={lastGame.opponent || '?'} size="sm" />
            <div className="grow" style={{ minWidth: 0 }}>
              <b className="small" style={{ fontSize: 14 }}>vs {lastGame.opponent || 'Opponent'}</b>
              <div className="xs muted">Room {code} · {rupees(stake)} entry · {formatDateTime(lastGame.timestamp)}</div>
            </div>
          </div>
        ) : (
          <div className="field">
            <label htmlFor="rc">Ludo King room code</label>
            <div className="input"><input id="rc" value={roomCode} onChange={(e) => setRoomCode(e.target.value.replace(/\s/g, '').toUpperCase())} placeholder="Room code (4–12 characters)" maxLength={12} /></div>
          </div>
        )}
      </div>

      <p className="overline mt20" style={{ marginBottom: 10 }}>How did it go?</p>
      <div className="choice">
        <button className={`win ${outcome === 'won' ? 'on' : ''}`} onClick={() => setOutcome('won')}>
          <span className="ico ok"><LuTrophy /></span><b>I won</b><small>Upload a screenshot</small>
        </button>
        <button className={`lose ${outcome === 'lost' ? 'on' : ''}`} onClick={() => setOutcome('lost')}>
          <span className="ico danger"><LuX /></span><b>I lost</b><small>Close the match</small>
        </button>
      </div>

      {outcome === 'won' && (
        <>
          <p className="overline mt20" style={{ marginBottom: 10 }}>Winning screenshot</p>
          {previewUrl ? (
            <div className="shot-prev">
              <img src={previewUrl} alt="Your winning screenshot" />
              <label className="btn ghost sm chg">Change<input type="file" accept="image/*" onChange={onFile} hidden /></label>
            </div>
          ) : (
            <label className="upload-box">
              <input type="file" accept="image/*" onChange={onFile} />
              <div><LuUpload /><b>Upload screenshot</b><small>The Ludo King win screen · under 5 MB</small></div>
            </label>
          )}
          {screenshot && (
            <div className="row xs muted mt8"><LuImage size={14} className="text-ok" />{screenshot.name} · {(screenshot.size / 1024 / 1024).toFixed(1)} MB</div>
          )}
          <button className="btn primary mt16" onClick={submitWin} disabled={uploading || !screenshot || code.length < 4}>
            {uploading && <Spinner />}{uploading ? 'Uploading…' : 'Submit for verification'}
          </button>
          <p className="center xs faint mt12">Fake screenshots lead to a permanent ban</p>
        </>
      )}

      {outcome === 'lost' && (
        <div className="card mt20">
          <p className="small muted" style={{ lineHeight: 1.5 }}>Confirm you lost room <b style={{ color: 'var(--text)' }}>{code || '—'}</b>. An admin settles the match, and you won't be able to submit it as a win.</p>
          <button className="btn danger mt12" onClick={declareLoss} disabled={savingLoss || !code}>
            {savingLoss && <Spinner />}{savingLoss ? 'Saving…' : 'Yes, I lost this game'}
          </button>
        </div>
      )}
    </>
  );
}

export default MatchVerification;
