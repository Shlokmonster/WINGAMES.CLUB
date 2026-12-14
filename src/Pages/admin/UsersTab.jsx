import { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { LuSearch, LuUsers, LuPlus, LuMinus, LuChevronLeft } from 'react-icons/lu';

import { api } from '../../lib/api';
import { Avatar, EmptyState, PageLoader, Spinner } from '../../Components/ui';
import { rupees, formatDateTime } from '../../lib/format';
import { phoneLabel } from './adminHooks';

function UserDetail({ id, onBack }) {
  const [data, setData] = useState(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api(`/api/admin/users/${id}`).then(setData).catch((e) => { toast.error(e.message); onBack(); });
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function adjust(sign) {
    const value = Number(amount);
    if (!(value > 0)) { toast.error('Enter an amount'); return; }
    if (reason.trim().length < 3) { toast.error('Write a short reason'); return; }
    if (!window.confirm(`${sign > 0 ? 'Add' : 'Deduct'} ${rupees(value)} ${sign > 0 ? 'to' : 'from'} ${data.user.username}?`)) return;
    setBusy(true);
    try {
      const r = await api(`/api/admin/users/${id}/adjust`, { method: 'POST', body: { amount: sign * value, reason } });
      toast.success(`Balance is now ${rupees(r.balance)}`);
      setAmount(''); setReason('');
      load();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  if (!data) return <PageLoader />;
  const { user, wallet, kycStatus, matches, transactions } = data;
  return (
    <>
      <button className="btn text sm" style={{ width: 'auto', paddingLeft: 0 }} onClick={onBack}><LuChevronLeft />All users</button>
      <div className="card mt8">
        <div className="row">
          <Avatar name={user.username || '?'} />
          <div className="grow"><b>{user.username}</b><div className="xs muted">{phoneLabel(user.phone)}{user.isAdmin && ' · Admin'}</div></div>
        </div>
        <div className="adm-stats mt12">
          <div><small>Balance</small><b className="num">{rupees(wallet?.balance ?? 0)}</b></div>
          <div><small>Deposited</small><b className="num">{rupees(wallet?.total_deposited ?? 0)}</b></div>
          <div><small>Played</small><b className="num">{rupees(wallet?.total_bet_amount ?? 0)}</b></div>
          <div><small>Matches</small><b className="num">{matches}</b></div>
        </div>
        <div className="xs muted mt8">KYC: {kycStatus}</div>
      </div>

      <div className="card mt12">
        <b className="small">Adjust balance</b>
        <div className="field mt8"><div className="input"><span className="accent">₹</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} placeholder="Amount" /></div></div>
        <div className="field mt8"><div className="input"><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Reason (kept in their history)" /></div></div>
        <div className="btn-row mt12">
          <button className="btn ok sm" style={{ width: '100%' }} onClick={() => adjust(1)} disabled={busy}>{busy ? <Spinner /> : <LuPlus />}Add</button>
          <button className="btn danger sm" style={{ width: '100%' }} onClick={() => adjust(-1)} disabled={busy}><LuMinus />Deduct</button>
        </div>
      </div>

      <p className="overline mt20" style={{ marginBottom: 8 }}>Recent transactions</p>
      {transactions.length === 0 ? <p className="small muted">No transactions yet.</p> : (
        <div className="card tight">
          {transactions.map((t) => (
            <div className="list-row" key={t.id}>
              <div className="grow" style={{ minWidth: 0 }}><b className="small">{t.type.replace(/_/g, ' ')}</b><small>{t.description || ''} · {formatDateTime(t.created_at)}</small></div>
              <div style={{ textAlign: 'right' }}><b className="num small">{rupees(t.amount)}</b><small className="xs muted" style={{ display: 'block' }}>{t.status}</small></div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export default function UsersTab() {
  const [q, setQ] = useState('');
  const [users, setUsers] = useState(null);
  const [selected, setSelected] = useState(null);
  const [searching, setSearching] = useState(false);

  async function search(e) {
    e?.preventDefault();
    if (q.trim().length < 2) return;
    setSearching(true);
    try { setUsers((await api(`/api/admin/users?q=${encodeURIComponent(q.trim())}`)).users); } catch (err) { toast.error(err.message); } finally { setSearching(false); }
  }

  if (selected) return <UserDetail id={selected} onBack={() => setSelected(null)} />;
  return (
    <>
      <form className="row mt12" onSubmit={search}>
        <div className="input grow"><LuSearch /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Mobile number or username" aria-label="Search users" /></div>
        <button className="btn primary auto" type="submit" disabled={searching || q.trim().length < 2}>{searching ? <Spinner /> : 'Search'}</button>
      </form>
      {users === null ? (
        <div className="mt16"><EmptyState icon={<LuUsers />} title="Find a player">Search by 10-digit mobile number or part of a username.</EmptyState></div>
      ) : users.length === 0 ? (
        <div className="mt16"><EmptyState icon={<LuUsers />} title="No players found" /></div>
      ) : (
        <div className="card tight mt12">
          {users.map((u) => (
            <div className="list-row link" key={u.id} role="button" tabIndex={0} onClick={() => setSelected(u.id)} onKeyDown={(e) => e.key === 'Enter' && setSelected(u.id)}>
              <Avatar name={u.username || '?'} size="sm" />
              <div className="grow"><b className="small">{u.username}</b><small>{phoneLabel(u.phone)}</small></div>
              <b className="num small">{u.balance === null ? '—' : rupees(u.balance)}</b>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
