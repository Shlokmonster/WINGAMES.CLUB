import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import {
  LuCamera, LuPencil, LuCheck, LuGift, LuShieldCheck, LuWallet, LuHistory, LuHeadset, LuInfo,
  LuDownload, LuLogOut, LuChevronRight, LuKeyRound, LuLock, LuEye, LuEyeOff, LuLayoutDashboard } from 'react-icons/lu';

import { supabase } from '../lib/supabase';
import { useSession } from '../lib/useSession';
import { promptInstall } from '../lib/pwa';
import { rupees } from '../lib/format';
import { Avatar, Sheet, Spinner } from './ui';

const KYC_LABEL = { approved: 'Verified', pending: 'Under review', rejected: 'Rejected · resubmit', none: 'Not submitted' };

function MenuRow({ icon: Icon, tone = 'mute', title, sub, onClick }) {
  return (
    <div className="list-row link" onClick={onClick} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onClick()}>
      <span className={`ico sm ${tone}`}><Icon /></span>
      <div className="grow"><b>{title}</b>{sub && <small>{sub}</small>}</div>
      <LuChevronRight className="chev" />
    </div>
  );
}

export default function Account() {
  const navigate = useNavigate();
  const { user, profile, balance, setProfile, signOut } = useSession();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [kyc, setKyc] = useState(null);
  const [matches, setMatches] = useState(null);
  const [refEarned, setRefEarned] = useState(null);
  const [pwOpen, setPwOpen] = useState(false);

  useEffect(() => { setName(profile?.username || ''); }, [profile?.username]);

  useEffect(() => {
    if (!user) return;
    supabase.from('kyc_submissions').select('status').eq('user_id', user.id).order('submitted_at', { ascending: false }).limit(1)
      .then(({ data }) => setKyc(data?.[0]?.status || 'none'));
    supabase.from('game_players').select('game_id', { count: 'exact', head: true }).eq('user_id', user.id)
      .then(({ count }) => setMatches(count ?? null));
    supabase.from('referral_rewards').select('amount').eq('referrer_id', user.id).in('status', ['credited', 'completed'])
      .then(({ data }) => setRefEarned((data || []).reduce((s, r) => s + Number(r.amount || 0), 0)));
  }, [user]);

  const phone = user?.email?.split('@')[0] || '';

  async function saveName() {
    const username = name.trim();
    if (!username) { toast.error('Username can\'t be empty'); return; }
    setSaving(true);
    const { error } = await supabase.from('profiles').upsert({ id: user.id, username, updated_at: new Date() });
    setSaving(false);
    if (error) { toast.error('Could not update username'); return; }
    setProfile({ ...profile, username });
    setEditing(false);
    toast.success('Username updated');
  }

  async function uploadAvatar(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 3 * 1024 * 1024) { toast.error('Photo must be under 3 MB'); return; }
    setUploading(true);
    try {
      const path = `${user.id}/${Date.now()}.${file.name.split('.').pop()}`;
      const { error } = await supabase.storage.from('avatars').upload(path, file);
      if (error) throw error;
      const { data: { publicUrl } } = supabase.storage.from('avatars').getPublicUrl(path);
      const { error: upErr } = await supabase.from('profiles').upsert({ id: user.id, avatar_url: publicUrl, updated_at: new Date() });
      if (upErr) throw upErr;
      setProfile({ ...profile, avatar_url: publicUrl });
    } catch (err) {
      console.error(err);
      toast.error('Could not upload photo');
    } finally {
      setUploading(false);
    }
  }

  async function handleSignOut() {
    await signOut();
    navigate('/');
  }

  return (
    <>
      <div className="profile-head">
        <label className="avatar-edit" aria-label="Change profile photo">
          <Avatar name={profile?.username || '?'} src={profile?.avatar_url} size="xl" />
          <span className="cam">{uploading ? <Spinner /> : <LuCamera />}</span>
          <input type="file" accept="image/*" onChange={uploadAvatar} hidden disabled={uploading} />
        </label>

        {editing ? (
          <div className="name-edit mt12">
            <div className="input" style={{ height: 44 }}>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={24} autoFocus onKeyDown={(e) => e.key === 'Enter' && saveName()} />
            </div>
            <button className="btn primary sm" onClick={saveName} disabled={saving}>{saving ? <Spinner /> : <LuCheck />}</button>
          </div>
        ) : (
          <h1>
            {profile?.username || '…'}
            <button className="icon-btn" style={{ width: 30, height: 30 }} onClick={() => setEditing(true)} aria-label="Edit username"><LuPencil /></button>
          </h1>
        )}
        <p className="small muted">+91 {phone.slice(0, 5)} {phone.slice(5)}</p>
        <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}>
          {kyc === 'approved' && <span className="badge ok"><LuCheck />KYC verified</span>}
          {matches !== null && <span className="badge accent">{matches} matches</span>}
        </div>
      </div>

      {profile?.is_admin && (
        <>
          <div className="menu-title">Admin</div>
          <div className="menu">
            <MenuRow icon={LuLayoutDashboard} tone="accent" title="Admin dashboard" sub="Results, deposits, withdrawals, KYC, users" onClick={() => navigate('/admin')} />
          </div>
        </>
      )}

      <div className="menu-title">Earn</div>
      <div className="menu">
        <MenuRow icon={LuGift} tone="accent" title="Refer & earn" sub={refEarned ? `${rupees(refEarned)} earned so far` : 'Invite friends, earn 2% of their wins'} onClick={() => navigate('/refer')} />
      </div>

      <div className="menu-title">Account</div>
      <div className="menu">
        <MenuRow icon={LuShieldCheck} tone={kyc === 'approved' ? 'ok' : 'warn'} title="KYC verification" sub={kyc ? KYC_LABEL[kyc] : '…'} onClick={() => navigate('/kyc')} />
        <MenuRow icon={LuWallet} tone="info" title="Wallet" sub={balance === null ? '…' : `${rupees(balance)} balance`} onClick={() => navigate('/wallet')} />
        <MenuRow icon={LuHistory} title="History" sub="Transactions & matches" onClick={() => navigate('/history')} />
        <MenuRow icon={LuKeyRound} title="Change password" onClick={() => setPwOpen(true)} />
      </div>

      <div className="menu-title">Help</div>
      <div className="menu">
        <MenuRow icon={LuHeadset} title="Support" sub="Chat, call or email us" onClick={() => navigate('/support')} />
        <MenuRow icon={LuInfo} title="About WinGames" onClick={() => navigate('/aboutus')} />
        <MenuRow icon={LuDownload} title="Install the app" onClick={promptInstall} />
      </div>

      <button className="btn danger mt20" onClick={handleSignOut}><LuLogOut />Sign out</button>

      <ChangePasswordSheet open={pwOpen} onClose={() => setPwOpen(false)} />
    </>
  );
}

function ChangePasswordSheet({ open, onClose }) {
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const close = () => { setPw(''); setConfirm(''); setError(''); onClose(); };

  async function save(e) {
    e.preventDefault();
    setError('');
    if (pw.length < 6) { setError('Use at least 6 characters'); return; }
    if (pw !== confirm) { setError('Passwords don\'t match'); return; }
    setSaving(true);
    const { error: err } = await supabase.auth.updateUser({ password: pw });
    setSaving(false);
    if (err) { setError(err.message); return; }
    toast.success('Password changed');
    close();
  }

  return (
    <Sheet open={open} onClose={close} label="Change password">
      <h2>Change password</h2>
      <p className="small muted mt4">Signed in with a temporary password from support? Set your own here.</p>
      <form className="mt16" onSubmit={save}>
        <div className="field"><label htmlFor="np">New password</label>
          <div className="input"><LuLock /><input id="np" type={show ? 'text' : 'password'} value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
            <button type="button" className="eye" onClick={() => setShow((v) => !v)} aria-label="Toggle password visibility">{show ? <LuEyeOff size={16} /> : <LuEye size={16} />}</button></div></div>
        <div className="field"><label htmlFor="cp">Confirm new password</label>
          <div className="input"><LuLock /><input id="cp" type={show ? 'text' : 'password'} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" /></div></div>
        {error && <div className="banner danger mt12"><span>{error}</span></div>}
        <button className="btn primary mt16" type="submit" disabled={saving}>{saving && <Spinner />}{saving ? 'Saving…' : 'Update password'}</button>
      </form>
    </Sheet>
  );
}
