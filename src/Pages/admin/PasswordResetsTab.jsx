import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { LuKeyRound, LuMessageCircle, LuX } from 'react-icons/lu';

import { api } from '../../lib/api';
import { CopyButton, EmptyState, PageLoader, Spinner } from '../../Components/ui';
import { formatDateTime } from '../../lib/format';
import { SITE } from '../../config/site';

/**
 * Admin tool for "Forgot password" requests.
 * Setting a temporary password happens on the server (service role); the admin then
 * sends it to the player on WhatsApp. Non-admins get a 403 from the API.
 */
export default function PasswordResetsTab({ onChanged }) {
  const [status, setStatus] = useState('pending');
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(null);
  const [issued, setIssued] = useState({}); // id -> temp password

  const load = useCallback(() => {
    setRows(null);
    api(`/api/admin/password-resets?status=${status}`)
      .then((d) => setRows(d.requests || []))
      .catch((e) => { toast.error(e.message); setRows([]); });
  }, [status]);
  useEffect(() => { load(); }, [load]);

  async function resolve(id) {
    setBusy(id);
    try {
      const r = await api(`/api/admin/password-resets/${id}/resolve`, { method: 'POST' });
      setIssued((m) => ({ ...m, [id]: r.tempPassword }));
      toast.success('Temporary password set');
      onChanged?.();
    } catch (e) { toast.error(e.message); } finally { setBusy(null); }
  }

  async function reject(id) {
    setBusy(id);
    try {
      await api(`/api/admin/password-resets/${id}/reject`, { method: 'POST' });
      setRows((list) => list.filter((r) => r.id !== id));
      onChanged?.();
    } catch (e) { toast.error(e.message); } finally { setBusy(null); }
  }

  return (
    <>
      <div className="seg mt12">
        {['pending', 'resolved', 'rejected'].map((s) => (
          <button key={s} className={status === s ? 'on' : ''} onClick={() => setStatus(s)}>{s[0].toUpperCase() + s.slice(1)}</button>
        ))}
      </div>

      {rows === null ? <PageLoader /> : rows.length === 0 ? (
        <div className="mt16"><EmptyState icon={<LuKeyRound />} title={`No ${status} requests`} /></div>
      ) : rows.map((r) => {
        const temp = issued[r.id];
        const wa = temp && `https://wa.me/91${r.phone}?text=${encodeURIComponent(`Hi${r.username ? ` ${r.username}` : ''}, your temporary ${SITE.name} password is: ${temp}\nSign in and change it from Account → Change password.`)}`;
        return (
          <div className="card mt12" key={r.id}>
            <div className="between">
              <div>
                <b>+91 {r.phone}</b>
                <div className="xs muted">{r.username || 'No username given'} · {formatDateTime(r.created_at)}</div>
              </div>
              <span className={`badge ${r.status === 'pending' ? 'warn' : r.status === 'resolved' ? 'ok' : 'mute'}`}>{r.status}</span>
            </div>
            {r.note && <p className="small muted mt8">“{r.note}”</p>}
            {temp ? (
              <>
                <div className="copy-row mt12"><LuKeyRound className="accent" /><code>{temp}</code><CopyButton text={temp} /></div>
                <a className="btn ok mt8" href={wa} target="_blank" rel="noreferrer"><LuMessageCircle />Send on WhatsApp</a>
              </>
            ) : r.status === 'pending' && (
              <div className="btn-row mt12">
                <button className="btn primary sm" style={{ width: '100%' }} onClick={() => resolve(r.id)} disabled={busy === r.id}>
                  {busy === r.id ? <Spinner /> : <LuKeyRound />}Set temp password
                </button>
                <button className="btn danger sm" style={{ width: '100%' }} onClick={() => reject(r.id)} disabled={busy === r.id}><LuX />Reject</button>
              </div>
            )}
          </div>
        );
      })}
      <p className="xs faint center mt16">Verify the username or note matches the account before resetting.</p>
    </>
  );
}
