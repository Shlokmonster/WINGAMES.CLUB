import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { LuCopy, LuMessageCircle, LuLink, LuShare2, LuSend, LuInstagram, LuFacebook, LuTwitter, LuMail, LuUsers } from 'react-icons/lu';

import { supabase } from '../lib/supabase';
import { useSession } from '../lib/useSession';
import { Avatar, CopyButton, EmptyState, PageBar, PageLoader, Sheet } from '../Components/ui';
import { useCopy } from '../lib/useCopy';
import { formatDateTime, rupees } from '../lib/format';
import { RULES, SITE } from '../config/site';

function shareText(code, link) {
  return `🎲 Play Ludo & win real cash on ${SITE.name}! Sign up with my code ${code} and get ₹${RULES.signupBonus} free. ${link}`;
}

async function ensureReferralCode(userId, existing) {
  if (existing) return existing;
  const code = Math.random().toString(36).substring(2, 10).toUpperCase();
  const { data, error } = await supabase.from('profiles').update({ referral_code: code }).eq('id', userId).select('referral_code').single();
  if (error) throw error;
  return data.referral_code;
}

export default function ReferPage() {
  const { user, profile, setProfile } = useSession();
  const [params, setParams] = useSearchParams();
  const [code, setCode] = useState(profile?.referral_code || '');
  const [friends, setFriends] = useState(null);
  const [earned, setEarned] = useState(0);
  const shareOpen = params.get('share') === '1';
  const setShareOpen = (open) => setParams(open ? { share: '1' } : {}, { replace: true });

  // Referral code (generated on first visit if the profile doesn't have one)
  useEffect(() => {
    if (!user || !profile) return;
    ensureReferralCode(user.id, profile.referral_code)
      .then((c) => { setCode(c); if (c !== profile.referral_code) setProfile({ ...profile, referral_code: c }); })
      .catch((e) => console.error('Referral code failed:', e.message));
  }, [user, profile]); // eslint-disable-line react-hooks/exhaustive-deps

  // Friends + earnings
  useEffect(() => {
    if (!user) return;
    (async () => {
      const [{ data: refs }, { data: rewards }] = await Promise.all([
        supabase.from('referrals').select('id, referred_id, status, created_at').eq('referrer_id', user.id).order('created_at', { ascending: false }),
        supabase.from('referral_rewards').select('referred_id, amount, status').eq('referrer_id', user.id).in('status', ['credited', 'completed']),
      ]);
      const byFriend = {};
      (rewards || []).forEach((r) => { byFriend[r.referred_id] = (byFriend[r.referred_id] || 0) + Number(r.amount || 0); });
      setEarned(Object.values(byFriend).reduce((a, b) => a + b, 0));

      const ids = (refs || []).map((r) => r.referred_id);
      let names = {};
      if (ids.length) {
        const { data: profs } = await supabase.from('profiles').select('id, username').in('id', ids);
        names = Object.fromEntries((profs || []).map((p) => [p.id, p.username]));
      }
      setFriends((refs || []).map((r) => ({ ...r, username: names[r.referred_id] || 'New player', earned: byFriend[r.referred_id] || 0 })));
    })().catch((e) => { console.error('Referrals failed:', e.message); setFriends([]); });
  }, [user]);

  if (!code) return <PageLoader />;
  const link = `${window.location.origin}/auth?ref=${code}`;
  const text = shareText(code, link);

  return (
    <>
      <PageBar title="Refer & earn" />

      <section className="ref-code">
        <div className="overline">Earn {RULES.referralPercent}% of every win your friends make</div>
        <b className="code">{code}</b>
        <div className="btn-row">
          <CopyButton text={code} label="Copy code" className="btn ghost sm" />
          <a className="btn primary sm" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer"><LuMessageCircle />WhatsApp</a>
        </div>
      </section>

      <div className="copy-row mt12">
        <LuLink className="muted" />
        <code>{link.replace(/^https?:\/\//, '')}</code>
        <button className="btn ghost sm" onClick={() => setShareOpen(true)} aria-label="More ways to share"><LuShare2 /></button>
      </div>

      <div className="stat-tiles two mt16">
        <div><b>{friends ? friends.length : '…'}</b><small>Friends joined</small></div>
        <div><b className="accent">{rupees(earned)}</b><small>Total earned</small></div>
      </div>

      <div className="sec"><h2>How it works</h2></div>
      <div className="card tight">
        <ol className="howto">
          <li><span>Share your code or link with friends</span></li>
          <li><span>They sign up with it and get <b>₹{RULES.signupBonus} free</b></span></li>
          <li><span>You earn <b>{RULES.referralPercent}%</b> of everything they win</span></li>
        </ol>
        <p className="xs faint mt12">Example: your friend wins ₹10,000 in battles → you get ₹{(10000 * RULES.referralPercent) / 100}.</p>
      </div>

      <div className="sec"><h2>Your friends</h2></div>
      {friends === null ? <PageLoader /> : friends.length === 0 ? (
        <EmptyState icon={<LuUsers />} title="No friends yet">Share your code. Friends who join show up here.</EmptyState>
      ) : (
        <div className="menu">
          {friends.map((f) => (
            <div className="list-row" key={f.id}>
              <Avatar name={f.username} size="sm" />
              <div className="grow"><b>{f.username}</b><small>Joined {formatDateTime(f.created_at)}</small></div>
              {f.earned > 0 ? <span className="badge ok">{rupees(f.earned)} earned</span> : <span className="badge mute">No wins yet</span>}
            </div>
          ))}
        </div>
      )}

      <ShareSheet open={shareOpen} onClose={() => setShareOpen(false)} text={text} link={link} />
    </>
  );
}

function ShareSheet({ open, onClose, text, link }) {
  const [copied, copy] = useCopy();
  const enc = encodeURIComponent;
  const targets = [
    { name: 'WhatsApp', bg: '#25D366', icon: LuMessageCircle, href: `https://wa.me/?text=${enc(text)}` },
    { name: 'Telegram', bg: '#229ED9', icon: LuSend, href: `https://t.me/share/url?url=${enc(link)}&text=${enc(text)}` },
    { name: 'Facebook', bg: '#1877F2', icon: LuFacebook, href: `https://www.facebook.com/sharer/sharer.php?u=${enc(link)}` },
    { name: 'X', bg: '#000', icon: LuTwitter, href: `https://twitter.com/intent/tweet?text=${enc(text)}` },
    { name: 'Email', bg: '#EA4335', icon: LuMail, href: `mailto:?subject=${enc(`Join me on ${SITE.name}`)}&body=${enc(text)}` },
  ];
  const nativeShare = async () => {
    if (navigator.share) {
      try { await navigator.share({ title: SITE.name, text, url: link }); } catch { /* cancelled */ }
    } else {
      copy(text);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} label="Share WinGames">
      <h2>Share WinGames</h2>
      <div className="card tight raised mt12">
        <p className="small" style={{ lineHeight: 1.5 }}>{text.replace(link, '')}</p>
        <p className="xs muted mt8" style={{ wordBreak: 'break-all' }}>{link}</p>
      </div>
      <div className="share-grid mt16">
        {targets.map((t) => (
          <a key={t.name} href={t.href} target="_blank" rel="noreferrer">
            <span className="ico" style={{ background: t.bg, color: '#fff' }}><t.icon /></span>{t.name}
          </a>
        ))}
        <button onClick={() => copy(text)}>
          <span className="ico mute">{copied ? '✓' : <LuCopy />}</span>{copied ? 'Copied' : 'Copy text'}
        </button>
      </div>
      {typeof navigator !== 'undefined' && navigator.share && (
        <button className="btn ghost mt16" onClick={nativeShare}><LuInstagram />More apps (Instagram, SMS…)</button>
      )}
    </Sheet>
  );
}
