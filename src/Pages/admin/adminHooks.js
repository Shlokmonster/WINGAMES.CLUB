import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { api } from '../../lib/api';

/** Load an admin list endpoint; reload() after an action. */
export function useAdminList(path, key) {
  const [data, setData] = useState(null);
  const load = useCallback(() => {
    setData(null);
    api(path).then((d) => setData(key ? d[key] || [] : d)).catch((e) => { toast.error(e.message); setData(key ? [] : {}); });
  }, [path, key]);
  useEffect(() => { load(); }, [load]);
  return [data, load, setData];
}

/** Run an admin action with a busy flag and toasts. */
export function useAction(onDone) {
  const [busy, setBusy] = useState(null);
  const run = async (id, fn, success) => {
    setBusy(id);
    try {
      const r = await fn();
      if (success) toast.success(typeof success === 'function' ? success(r) : success);
      onDone?.(r);
      return r;
    } catch (e) {
      toast.error(e.message);
      return null;
    } finally {
      setBusy(null);
    }
  };
  return [busy, run];
}

export const phoneLabel = (p) => (p ? `+91 ${p.slice(0, 5)} ${p.slice(5)}` : 'No phone');
