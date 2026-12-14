import { useState } from 'react';
import { LuCheck, LuUndo2, LuArrowUpFromLine, LuShieldAlert } from 'react-icons/lu';

import { api } from '../../lib/api';
import { CopyButton, EmptyState, PageLoader } from '../../Components/ui';
import { rupees, formatDateTime } from '../../lib/format';
import { RULES } from '../../config/site';
import { useAdminList, useAction, phoneLabel } from './adminHooks';
import { ConfirmSheet, StatusSeg } from './shared';

const KYC_BADGE = { approved: ['ok', 'KYC verified'], pending: ['warn', 'KYC pending'], rejected: ['danger', 'KYC rejected'], none: ['mute', 'No KYC'] };

export default function WithdrawalsTab({ onChanged }) {
  const [status, setStatus] = useState('pending');
  const [rows, reload] = useAdminList(`/api/admin/withdrawals?status=${status}`, 'withdrawals');
  const [confirm, setConfirm] = useState(null);
  const [, run] = useAction(() => { reload(); onChanged?.(); });
  const kycLimit = RULES.kycRequiredAbove;

  const paid = (r) => setConfirm({
    title: `Mark ${rupees(r.amount)} as paid?`,
    body: <>First send <b>{rupees(r.amount)}</b> to <b>{r.upi_id}</b> from your UPI app, then mark it paid here. The money already left {r.username}'s wallet.</>,
    cta: "I've paid it", tone: 'ok', note: 'optional', notePlaceholder: 'e.g. UPI ref 4123…',
    onConfirm: (note) => run(r.id, () => api(`/api/admin/withdrawals/${r.id}/paid`, { method: 'POST', body: { note } }), 'Marked as paid').then(Boolean),
  });
  const reject = (r) => setConfirm({
    title: 'Reject and return the money?',
    body: <>{rupees(r.amount)} goes back to {r.username}'s wallet.</>,
    cta: `Return ${rupees(r.amount)} to wallet`, tone: 'danger', note: 'required', notePlaceholder: 'e.g. UPI ID is invalid',
    onConfirm: (note) => run(r.id, () => api(`/api/admin/withdrawals/${r.id}/reject`, { method: 'POST', body: { note } }), 'Withdrawal rejected; money returned').then(Boolean),
  });

  return (
    <>
      <StatusSeg value={status} onChange={setStatus} options={[['pending', 'To pay'], ['approved', 'Paid'], ['rejected', 'Rejected']]} />
      {rows === null ? <PageLoader /> : rows.length === 0 ? (
        <div className="mt16"><EmptyState icon={<LuArrowUpFromLine />} title={status === 'pending' ? 'Nothing to pay' : `No ${status} withdrawals`} /></div>
      ) : rows.map((r) => {
        const [tone, label] = KYC_BADGE[r.kycStatus] || KYC_BADGE.none;
        const kycProblem = Number(r.amount) > kycLimit && r.kycStatus !== 'approved';
        return (
          <div className="card mt12" key={r.id}>
            <div className="between">
              <div>
                <b className="num" style={{ fontSize: 18 }}>{rupees(r.amount)}</b>
                <div className="xs muted">{r.username || 'Unknown'} · {phoneLabel(r.phone)}</div>
              </div>
              <span className={`badge ${tone}`}>{label}</span>
            </div>
            <div className="copy-row mt12"><code>{r.upi_id}</code><CopyButton text={r.upi_id} /></div>
            <div className="xs faint mt8">Requested {formatDateTime(r.created_at)}</div>
            {kycProblem && <div className="banner warn mt8"><LuShieldAlert /><span>Above {rupees(kycLimit)} without approved KYC. Check before paying.</span></div>}
            {r.admin_note && <p className="xs muted mt8">Note: {r.admin_note}</p>}
            {status === 'pending' && (
              <div className="btn-row mt12">
                <button className="btn ok sm" style={{ width: '100%' }} onClick={() => paid(r)}><LuCheck />Mark paid</button>
                <button className="btn danger sm" style={{ width: '100%' }} onClick={() => reject(r)}><LuUndo2 />Reject</button>
              </div>
            )}
          </div>
        );
      })}
      <ConfirmSheet confirm={confirm} onClose={() => setConfirm(null)} />
    </>
  );
}
