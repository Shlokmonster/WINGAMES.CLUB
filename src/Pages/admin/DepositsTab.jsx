import { useState } from 'react';
import { LuCheck, LuX, LuArrowDownToLine, LuImageOff } from 'react-icons/lu';

import { api } from '../../lib/api';
import { CopyButton, EmptyState, Lightbox, PageLoader } from '../../Components/ui';
import { rupees, formatDateTime } from '../../lib/format';
import { useAdminList, useAction, phoneLabel } from './adminHooks';
import { ConfirmSheet, StatusSeg } from './shared';

export default function DepositsTab({ onChanged }) {
  const [status, setStatus] = useState('pending');
  const [rows, reload] = useAdminList(`/api/admin/deposits?status=${status}`, 'deposits');
  const [zoom, setZoom] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [, run] = useAction(() => { reload(); onChanged?.(); });

  const approve = (r) => setConfirm({
    title: `Add ${rupees(r.amount)} to ${r.username}?`,
    body: <>Only approve after you see <b>{rupees(r.amount)}</b> with UTR <b>{r.transaction_id}</b> in your bank or UPI app.</>,
    cta: `Credit ${rupees(r.amount)}`, tone: 'ok', note: 'optional',
    onConfirm: (note) => run(r.id, () => api(`/api/admin/deposits/${r.id}/approve`, { method: 'POST', body: { note } }), `${rupees(r.amount)} added to ${r.username}`).then(Boolean),
  });
  const reject = (r) => setConfirm({
    title: 'Reject this deposit?',
    body: <>No money is added to {r.username}'s wallet.</>,
    cta: 'Reject deposit', tone: 'danger', note: 'required', notePlaceholder: 'e.g. UTR not found in bank statement',
    onConfirm: (note) => run(r.id, () => api(`/api/admin/deposits/${r.id}/reject`, { method: 'POST', body: { note } }), 'Deposit rejected').then(Boolean),
  });

  return (
    <>
      <StatusSeg value={status} onChange={setStatus} options={[['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected']]} />
      {rows === null ? <PageLoader /> : rows.length === 0 ? (
        <div className="mt16"><EmptyState icon={<LuArrowDownToLine />} title={`No ${status} deposits`} /></div>
      ) : rows.map((r) => (
        <div className="card mt12" key={r.id}>
          <div className="between">
            <div>
              <b className="num" style={{ fontSize: 18 }}>{rupees(r.amount)}</b>
              <div className="xs muted">{r.username || 'Unknown'} · {phoneLabel(r.phone)}</div>
            </div>
            <span className="xs faint">{formatDateTime(r.created_at)}</span>
          </div>
          <div className="adm-kv mt12">
            <span>UTR</span><b className="num">{r.transaction_id || '—'}</b>{r.transaction_id && <CopyButton text={r.transaction_id} className="btn ghost sm" />}
            <span>Paid from</span><b>{r.upi_id || '—'}</b><i />
          </div>
          {r.proofUrl ? (
            <button className="adm-thumb mt12" onClick={() => setZoom(r.proofUrl)} aria-label="Open payment proof"><img src={r.proofUrl} alt="Payment proof" loading="lazy" /></button>
          ) : <div className="adm-thumb empty mt12"><LuImageOff /><small>No proof uploaded</small></div>}
          {r.admin_note && <p className="xs muted mt8">Note: {r.admin_note}</p>}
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
