import { useState } from 'react';
import { LuCheck, LuX, LuShieldCheck, LuImageOff } from 'react-icons/lu';

import { api } from '../../lib/api';
import { EmptyState, Lightbox, PageLoader } from '../../Components/ui';
import { formatDateTime } from '../../lib/format';
import { useAdminList, useAction, phoneLabel } from './adminHooks';
import { ConfirmSheet, StatusSeg } from './shared';

const aadhaar = (n = '') => (n.length === 12 ? `${n.slice(0, 4)} ${n.slice(4, 8)} ${n.slice(8)}` : n);

function Doc({ url, label, onZoom }) {
  return url ? (
    <button className="adm-thumb" onClick={() => onZoom(url)} aria-label={`Open Aadhaar ${label}`}><img src={url} alt={`Aadhaar ${label}`} loading="lazy" /><small>{label}</small></button>
  ) : <div className="adm-thumb empty"><LuImageOff /><small>{label} missing</small></div>;
}

export default function KycTab({ onChanged }) {
  const [status, setStatus] = useState('pending');
  const [rows, reload] = useAdminList(`/api/admin/kyc?status=${status}`, 'submissions');
  const [zoom, setZoom] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [, run] = useAction(() => { reload(); onChanged?.(); });

  const approve = (r) => setConfirm({
    title: `Approve ${r.first_name}'s KYC?`,
    body: 'Check that the name, date of birth and Aadhaar number match both photos. Approved players can withdraw above ₹500.',
    cta: 'Approve KYC', tone: 'ok',
    onConfirm: () => run(r.id, () => api(`/api/admin/kyc/${r.id}/approve`, { method: 'POST' }), 'KYC approved').then(Boolean),
  });
  const reject = (r) => setConfirm({
    title: 'Reject this KYC?',
    body: 'The player sees your reason and can resubmit.',
    cta: 'Reject KYC', tone: 'danger', note: 'required', notePlaceholder: 'e.g. Back photo is blurry',
    onConfirm: (note) => run(r.id, () => api(`/api/admin/kyc/${r.id}/reject`, { method: 'POST', body: { note } }), 'KYC rejected').then(Boolean),
  });

  return (
    <>
      <StatusSeg value={status} onChange={setStatus} options={[['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected']]} />
      <p className="xs muted mt8">Photos open through private links that expire after 15 minutes.</p>
      {rows === null ? <PageLoader /> : rows.length === 0 ? (
        <div className="mt16"><EmptyState icon={<LuShieldCheck />} title={`No ${status} KYC`} /></div>
      ) : rows.map((r) => (
        <div className="card mt12" key={r.id}>
          <div className="between">
            <div>
              <b>{r.first_name}</b>
              <div className="xs muted">{r.username || 'Unknown'} · {phoneLabel(r.phone)}</div>
            </div>
            <span className="xs faint">{formatDateTime(r.submitted_at)}</span>
          </div>
          <div className="adm-kv mt12">
            <span>Aadhaar</span><b className="num">{aadhaar(r.aadhar_number)}</b><i />
            <span>Born</span><b>{r.date_of_birth}</b><i />
            <span>Email</span><b>{r.email || '—'}</b><i />
          </div>
          <div className="adm-docs mt12">
            <Doc url={r.frontUrl} label="Front" onZoom={setZoom} />
            <Doc url={r.backUrl} label="Back" onZoom={setZoom} />
          </div>
          {r.reviewer_notes && <p className="xs muted mt8">Reason: {r.reviewer_notes}</p>}
          {status === 'pending' && (
            <div className="btn-row mt12">
              <button className="btn ok sm" style={{ width: '100%' }} onClick={() => approve(r)}><LuCheck />Approve</button>
              <button className="btn danger sm" style={{ width: '100%' }} onClick={() => reject(r)}><LuX />Reject</button>
            </div>
          )}
        </div>
      ))}
      <Lightbox src={zoom} onClose={() => setZoom(null)} />
      <ConfirmSheet confirm={confirm} onClose={() => setConfirm(null)} />
    </>
  );
}
