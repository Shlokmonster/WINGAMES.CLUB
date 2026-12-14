import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { LuInfo, LuCamera, LuCheck, LuShieldCheck, LuClock, LuX, LuUser, LuMail, LuCalendar, LuCreditCard } from 'react-icons/lu';

import { supabase } from '../lib/supabase';
import { useSession } from '../lib/useSession';
import { MiniSteps, PageBar, PageLoader, Spinner } from '../Components/ui';
import { formatDateTime } from '../lib/format';
import { RULES } from '../config/site';

const DOB_RE = /^(0[1-9]|[12]\d|3[01])\/(0[1-9]|1[0-2])\/(19|20)\d{2}$/;

function isAdult(dob) {
  const [d, m, y] = dob.split('/').map(Number);
  const birth = new Date(y, m - 1, d);
  const eighteen = new Date(birth.getFullYear() + 18, birth.getMonth(), birth.getDate());
  return eighteen <= new Date();
}

const maskAadhaar = (n) => (n.length === 12 ? `XXXX XXXX ${n.slice(8)}` : n);

function StatusCard({ sub, onResubmit }) {
  const map = {
    pending: { icon: LuClock, tone: 'warn', title: 'KYC under review', body: 'We usually verify documents within 24 hours. You can keep playing meanwhile.' },
    approved: { icon: LuShieldCheck, tone: 'ok', title: 'KYC verified', body: 'Your identity is verified. Nothing else to do here.' },
    rejected: { icon: LuX, tone: 'danger', title: 'KYC rejected', body: 'Your documents could not be verified. Please resubmit clear photos of your Aadhaar card.' },
  };
  const s = map[sub.status] || map.pending;
  return (
    <div className="center" style={{ paddingTop: 10 }}>
      <span className={`ico ${s.tone}`} style={{ width: 78, height: 78, borderRadius: 24, margin: '0 auto' }}><s.icon size={36} /></span>
      <h2 className="h-display mt16" style={{ fontSize: 22 }}>{s.title}</h2>
      <p className="small muted mt8" style={{ lineHeight: 1.55 }}>{s.body}</p>
      {sub.status === 'rejected' && sub.reviewer_notes && (
        <div className="banner danger mt12" style={{ textAlign: 'left' }}><span><b>Reason:</b> {sub.reviewer_notes}</span></div>
      )}
      <div className="card tight raised mt20" style={{ textAlign: 'left' }}>
        <div className="between small"><span className="muted">Name</span><b>{sub.first_name}</b></div>
        <div className="between small mt8"><span className="muted">Aadhaar</span><b className="num">{maskAadhaar(sub.aadhar_number || '')}</b></div>
        <div className="between small mt8"><span className="muted">Submitted</span><b>{formatDateTime(sub.submitted_at)}</b></div>
      </div>
      {sub.status === 'rejected' && <button className="btn primary mt20" onClick={onResubmit}>Resubmit KYC</button>}
    </div>
  );
}

export default function KycPage() {
  const navigate = useNavigate();
  const { user } = useSession();
  const [existing, setExisting] = useState(undefined); // undefined = loading, null = none
  const [resubmitting, setResubmitting] = useState(false);
  const [step, setStep] = useState(0);
  const [form, setForm] = useState({ firstName: '', email: '', dob: '', aadharNumber: '' });
  const [front, setFront] = useState(null);
  const [back, setBack] = useState(null);
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!user) return;
    supabase.from('kyc_submissions').select('*').eq('user_id', user.id).order('submitted_at', { ascending: false }).limit(1)
      .then(({ data }) => setExisting(data?.[0] || null));
  }, [user]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  function validateDetails() {
    const e = {};
    if (!form.firstName.trim()) e.firstName = 'Enter your name as on Aadhaar';
    if (!/^\S+@\S+\.\S+$/.test(form.email)) e.email = 'Enter a valid email';
    if (!DOB_RE.test(form.dob)) e.dob = 'Use DD/MM/YYYY';
    else if (!isAdult(form.dob)) e.dob = 'You must be 18 or older';
    if (!/^\d{12}$/.test(form.aadharNumber)) e.aadharNumber = 'Aadhaar is 12 digits';
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function upload(file, side) {
    const path = `${user.id}/${side}_${Date.now()}`;
    const { error } = await supabase.storage.from('kyc-documents').upload(path, file, { cacheControl: '3600', upsert: false });
    if (error) throw error;
    return path; // private bucket: admins view it through a short-lived link

  }

  async function submit() {
    if (!front || !back) { toast.error('Upload both sides of your Aadhaar card'); return; }
    setLoading(true);
    try {
      const [frontUrl, backUrl] = await Promise.all([upload(front, 'front'), upload(back, 'back')]);
      const row = {
        user_id: user.id,
        first_name: form.firstName.trim(),
        email: form.email.trim(),
        date_of_birth: form.dob,
        aadhar_number: form.aadharNumber,
        front_image_url: frontUrl,
        back_image_url: backUrl,
        status: 'pending',
        submitted_at: new Date().toISOString(),
      };
      const { error } = await supabase.from('kyc_submissions').insert([row]);
      if (error) throw error;
      toast.success('KYC submitted. We\'ll review it soon.');
      setExisting(row);
      setResubmitting(false);
    } catch (err) {
      console.error('Error submitting KYC:', err);
      toast.error(`Could not submit KYC: ${err.message}`);
    } finally {
      setLoading(false);
    }
  }

  if (existing === undefined) return <PageLoader />;
  if (existing && !resubmitting) {
    return (
      <>
        <PageBar title="KYC verification" />
        <StatusCard sub={existing} onResubmit={() => { setResubmitting(true); setStep(0); }} />
      </>
    );
  }

  const UploadTile = ({ file, onFile, label }) => (
    <label className={`upload-box ${file ? 'done' : ''}`}>
      <input type="file" accept="image/*" onChange={(e) => onFile(e.target.files?.[0] || null)} />
      <div>{file ? <LuCheck /> : <LuCamera />}<b>{label}</b><small>{file ? 'Uploaded · tap to change' : 'Tap to upload'}</small></div>
    </label>
  );

  return (
    <>
      <PageBar title="KYC verification" onBack={step > 0 ? () => setStep(step - 1) : undefined} />
      <div className="banner info">
        <LuInfo />
        <span>Required to verify your age and location. You must be <b>18+</b> and not live in {RULES.restrictedStates.join(', ')}.</span>
      </div>
      <div className="mt16"><MiniSteps steps={['Details', 'Aadhaar', 'Review']} current={step} /></div>

      {step === 0 && (
        <form className="mt20" onSubmit={(e) => { e.preventDefault(); if (validateDetails()) setStep(1); }} noValidate>
          <div className="field"><label htmlFor="k-name">Full name (as on Aadhaar)</label>
            <div className={`input ${errors.firstName ? 'err' : ''}`}><LuUser /><input id="k-name" value={form.firstName} onChange={set('firstName')} placeholder="Enter name" /></div>
            {errors.firstName && <span className="hint err">{errors.firstName}</span>}</div>
          <div className="field"><label htmlFor="k-email">Email</label>
            <div className={`input ${errors.email ? 'err' : ''}`}><LuMail /><input id="k-email" type="email" value={form.email} onChange={set('email')} placeholder="you@example.com" /></div>
            {errors.email && <span className="hint err">{errors.email}</span>}</div>
          <div className="field"><label htmlFor="k-dob">Date of birth</label>
            <div className={`input ${errors.dob ? 'err' : ''}`}><LuCalendar /><input id="k-dob" value={form.dob} onChange={set('dob')} placeholder="DD/MM/YYYY" inputMode="numeric" maxLength={10} /></div>
            {errors.dob && <span className="hint err">{errors.dob}</span>}</div>
          <div className="field"><label htmlFor="k-aadhaar">Aadhaar number</label>
            <div className={`input ${errors.aadharNumber ? 'err' : ''}`}><LuCreditCard /><input id="k-aadhaar" value={form.aadharNumber} onChange={(e) => setForm((f) => ({ ...f, aadharNumber: e.target.value.replace(/\D/g, '').slice(0, 12) }))} placeholder="12-digit number" inputMode="numeric" /></div>
            {errors.aadharNumber && <span className="hint err">{errors.aadharNumber}</span>}</div>
          <button className="btn primary mt20" type="submit">Continue</button>
        </form>
      )}

      {step === 1 && (
        <>
          <p className="overline mt20" style={{ marginBottom: 10 }}>Aadhaar card photos</p>
          <div className="btn-row">
            <UploadTile file={front} onFile={setFront} label="Front" />
            <UploadTile file={back} onFile={setBack} label="Back" />
          </div>
          <ul className="mt16" style={{ listStyle: 'none', display: 'grid', gap: 8 }}>
            <li className="row xs muted"><LuCheck size={14} className="text-ok" />All four corners visible</li>
            <li className="row xs muted"><LuCheck size={14} className="text-ok" />No glare, text readable</li>
          </ul>
          <button className="btn primary mt20" disabled={!front || !back} onClick={() => setStep(2)}>Continue</button>
        </>
      )}

      {step === 2 && (
        <>
          <div className="card tight raised mt20">
            <div className="between small"><span className="muted">Name</span><b>{form.firstName}</b></div>
            <div className="between small mt8"><span className="muted">Email</span><b>{form.email}</b></div>
            <div className="between small mt8"><span className="muted">Date of birth</span><b>{form.dob}</b></div>
            <div className="between small mt8"><span className="muted">Aadhaar</span><b className="num">{maskAadhaar(form.aadharNumber)}</b></div>
            <div className="between small mt8"><span className="muted">Photos</span><b className="text-ok">Front + back ✓</b></div>
          </div>
          <button className="btn primary mt20" onClick={submit} disabled={loading}>{loading && <Spinner />}{loading ? 'Submitting…' : 'Submit for review'}</button>
          <button className="btn text mt8" onClick={() => navigate('/profile')}>Cancel</button>
          <p className="center xs faint mt12">Only used to verify your age and location</p>
        </>
      )}
    </>
  );
}
