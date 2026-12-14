import { useState } from 'react';
import { LuHeadset, LuMessageCircle, LuPhone, LuSend, LuInstagram, LuMail, LuChevronRight, LuChevronDown } from 'react-icons/lu';
import { PageBar } from '../Components/ui';
import { SITE, RULES } from '../config/site';

const FAQ = [
  { q: 'My deposit isn\'t showing yet', a: 'Deposits are checked by hand and usually credited within 10–30 minutes. Make sure you entered the correct UTR. If it\'s been over an hour, message us with the UTR.' },
  { q: 'Why can\'t I withdraw?', a: `Withdrawals unlock once you've played your total deposit at least once. The ₹${RULES.signupBonus} welcome bonus can only be withdrawn after your first deposit of ₹${RULES.minDeposit} or more. Your Wallet shows exactly what's left.` },
  { q: 'Opponent isn\'t sharing the room code', a: `If no code arrives within ${RULES.roomCodeSeconds / 60} minutes, the match is cancelled automatically and nothing is deducted.` },
  { q: 'I forgot my password', a: 'Tap "Forgot password?" on the sign-in screen. Our team will WhatsApp you a temporary password.' },
];

const CHANNELS = [
  { icon: LuPhone, color: '#25D366', title: 'Call us', sub: SITE.supportPhone, href: SITE.supportPhoneHref },
  { icon: LuSend, color: '#229ED9', title: 'Telegram channel', sub: 'Updates & community', href: SITE.telegramHref },
  { icon: LuInstagram, color: '#E1306C', title: 'Instagram', sub: 'Announcements', href: SITE.instagramHref },
  { icon: LuMail, color: '#EA4335', title: 'Email', sub: SITE.supportEmail, href: `mailto:${SITE.supportEmail}` },
];

export default function Support() {
  const [open, setOpen] = useState(null);
  return (
    <>
      <PageBar title="Support" />
      <div className="card support-hero">
        <div className="row">
          <span className="ico ok"><LuHeadset /></span>
          <div className="grow"><b>We're here to help</b><small className="muted" style={{ display: 'block' }}>Usually reply within 24 hours</small></div>
          <span className="badge ok"><span className="pulse" />24/7</span>
        </div>
        <a className="btn ok mt12" href={SITE.supportWhatsAppHref} target="_blank" rel="noreferrer"><LuMessageCircle />Chat on WhatsApp</a>
      </div>

      <div className="sec"><h2>Other ways to reach us</h2></div>
      <div className="menu">
        {CHANNELS.map((c) => (
          <a className="list-row" key={c.title} href={c.href} target={c.href.startsWith('http') ? '_blank' : undefined} rel="noreferrer">
            <span className="ico" style={{ background: `${c.color}24`, color: c.color }}><c.icon /></span>
            <div className="grow"><b>{c.title}</b><small>{c.sub}</small></div>
            <LuChevronRight className="chev" />
          </a>
        ))}
      </div>

      <div className="sec"><h2>Common questions</h2></div>
      <div className="menu">
        {FAQ.map((f, i) => (
          <div key={f.q} className="faq">
            <button className="list-row" style={{ width: '100%', textAlign: 'left' }} onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
              <div className="grow"><b style={{ fontWeight: 600, fontSize: 13.5 }}>{f.q}</b></div>
              {open === i ? <LuChevronDown className="chev" /> : <LuChevronRight className="chev" />}
            </button>
            {open === i && <p className="small muted faq-a">{f.a}</p>}
          </div>
        ))}
      </div>
    </>
  );
}
