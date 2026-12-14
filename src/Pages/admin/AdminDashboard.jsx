import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { LuShieldAlert } from 'react-icons/lu';

import { api } from '../../lib/api';
import { EmptyState, PageBar, PageLoader } from '../../Components/ui';
import ResultsTab from './ResultsTab';
import DepositsTab from './DepositsTab';
import WithdrawalsTab from './WithdrawalsTab';
import KycTab from './KycTab';
import UsersTab from './UsersTab';
import PasswordResetsTab from './PasswordResetsTab';

const TABS = [
  { id: 'results', label: 'Results', count: 'results', Comp: ResultsTab },
  { id: 'deposits', label: 'Deposits', count: 'deposits', Comp: DepositsTab },
  { id: 'withdrawals', label: 'Withdrawals', count: 'withdrawals', Comp: WithdrawalsTab },
  { id: 'kyc', label: 'KYC', count: 'kyc', Comp: KycTab },
  { id: 'users', label: 'Users', Comp: UsersTab },
  { id: 'resets', label: 'Password resets', count: 'passwordResets', Comp: PasswordResetsTab },
];

/**
 * Admin dashboard. Everything goes through /api/admin/* on the server, which checks
 * profiles.is_admin on every request; this page only hides itself from non-admins.
 */
export default function AdminDashboard() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t.id === params.get('tab')) || TABS[0];
  const [counts, setCounts] = useState(null);
  const [denied, setDenied] = useState(false);

  const refreshCounts = useCallback(() => {
    api('/api/admin/overview').then(setCounts).catch((e) => {
      if (e.status === 401 || e.status === 403) setDenied(true);
      else setCounts({});
    });
  }, []);
  useEffect(() => { refreshCounts(); }, [refreshCounts]);

  if (denied) {
    return (
      <>
        <PageBar title="Admin" />
        <EmptyState icon={<LuShieldAlert />} title="Admins only">You don't have access to this page.</EmptyState>
      </>
    );
  }
  if (!counts) return <><PageBar title="Admin" /><PageLoader /></>;

  const { Comp } = tab;
  return (
    <>
      <PageBar title="Admin" />
      {counts.disputed > 0 && tab.id !== 'results' && (
        <button className="banner danger" style={{ width: '100%', textAlign: 'left' }} onClick={() => setParams({ tab: 'results' })}>
          <LuShieldAlert /><span><b>{counts.disputed} disputed {counts.disputed === 1 ? 'result' : 'results'}</b>: both players claim the win. Tap to review.</span>
        </button>
      )}
      <div className="chips scroll mt12" role="tablist" aria-label="Admin sections">
        {TABS.map((t) => {
          const n = t.count ? counts[t.count] : 0;
          return (
            <button key={t.id} role="tab" aria-selected={t.id === tab.id} className={`chip ${t.id === tab.id ? 'on' : ''}`} onClick={() => setParams({ tab: t.id })}>
              {t.label}{n > 0 && <span className="adm-count">{n}</span>}
            </button>
          );
        })}
      </div>
      <Comp key={tab.id} onChanged={refreshCounts} />
    </>
  );
}
