// Minimal in-memory stand-in for the parts of supabase-js the server uses.
// Supports: from(table).select/insert/update/delete with eq/gte/in/order/limit,
// single/maybeSingle, plus rpc() handlers you pass in and auth.getUser / auth.admin.updateUserById.

export function createFakeSupabase({ tables = {}, rpc = {}, uniqueSignupBonus = true, authUsers = {} } = {}) {
  const db = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
  const calls = { rpc: [], updateUserById: [] };
  let idSeq = 1;

  function query(table) {
    db[table] = db[table] || [];
    const state = { op: 'select', filters: [], payload: null, single: false, maybe: false, limit: null, order: null, head: false, count: null, returning: false };

    const matches = (row) => state.filters.every(([type, col, val]) => {
      if (type === 'eq') return row[col] === val;
      if (type === 'gte') return row[col] >= val;
      if (type === 'in') return val.includes(row[col]);
      if (type === 'ilike') return new RegExp(`^${String(val).split('%').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i').test(String(row[col] ?? ''));
      return true;
    });

    const run = () => {
      const rows = db[table];
      if (state.op === 'insert') {
        const inserted = [];
        for (const r of state.payload) {
          if (uniqueSignupBonus && table === 'wallet_transactions' && r.type === 'signup_bonus'
            && rows.some((x) => x.type === 'signup_bonus' && x.user_id === r.user_id)) {
            return { data: null, error: { code: '23505', message: 'duplicate key' } };
          }
          if (table === 'wallets' && rows.some((x) => x.user_id === r.user_id)) {
            return { data: null, error: { code: '23505', message: 'duplicate key' } };
          }
          const row = { id: `id-${idSeq++}`, created_at: new Date().toISOString(), ...r };
          rows.push(row);
          inserted.push(row);
        }
        return shape(inserted);
      }
      if (state.op === 'update') {
        const hit = rows.filter(matches);
        hit.forEach((r) => Object.assign(r, state.payload));
        return shape(hit);
      }
      if (state.op === 'delete') {
        db[table] = rows.filter((r) => !matches(r));
        return { data: null, error: null };
      }
      let out = rows.filter(matches);
      if (state.order) {
        const [col, asc] = state.order;
        out = [...out].sort((a, b) => (a[col] > b[col] ? 1 : -1) * (asc ? 1 : -1));
      }
      if (state.limit != null) out = out.slice(0, state.limit);
      if (state.head) return { data: null, count: out.length, error: null };
      return shape(out);
    };

    const shape = (rows) => {
      if (state.single) {
        if (rows.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'not one row' } };
        return { data: rows[0], error: null };
      }
      if (state.maybe) return { data: rows[0] || null, error: null };
      return { data: rows, error: null };
    };

    const q = {
      select(_cols, opts = {}) { if (state.op === 'select') state.op = 'select'; state.returning = true; if (opts.head) state.head = true; return q; },
      insert(rows) { state.op = 'insert'; state.payload = rows; return q; },
      update(patch) { state.op = 'update'; state.payload = patch; return q; },
      delete() { state.op = 'delete'; return q; },
      eq(c, v) { state.filters.push(['eq', c, v]); return q; },
      gte(c, v) { state.filters.push(['gte', c, v]); return q; },
      in(c, v) { state.filters.push(['in', c, v]); return q; },
      ilike(c, v) { state.filters.push(['ilike', c, v]); return q; },
      order(c, { ascending = true } = {}) { state.order = [c, ascending]; return q; },
      limit(n) { state.limit = n; return q; },
      single() { state.single = true; return q; },
      maybeSingle() { state.maybe = true; return q; },
      then(resolve, reject) { try { resolve(run()); } catch (e) { reject(e); } },
    };
    return q;
  }

  const defaultRpc = {
    ...rpc,
  };

  return {
    db,
    calls,
    from: (t) => query(t),
    rpc: async (name, args) => {
      calls.rpc.push([name, args]);
      const fn = defaultRpc[name];
      return fn ? fn(args) : { data: null, error: { code: '42883', message: `no rpc ${name}` } };
    },
    adminUpdateUserById: async (id, attrs) => { calls.updateUserById.push([id, attrs]); return { data: {}, error: null }; },
    adminGetUserById: async (id) => ({ data: { user: authUsers[id] ? { id, ...authUsers[id] } : null }, error: authUsers[id] ? null : { message: 'not found' } }),
    // Private storage: signed links are just tagged paths in tests.
    storage: { from: (bucket) => ({ createSignedUrl: async (path, ttl) => ({ data: { signedUrl: `signed://${bucket}/${path}?ttl=${ttl}` }, error: null }) }) },
  };
}

/** Swap the real client's methods for the fake's; returns a restore function. */
export function installFake(realSupabase, fake) {
  const orig = { from: realSupabase.from, rpc: realSupabase.rpc, update: realSupabase.auth.admin?.updateUserById, get: realSupabase.auth.admin?.getUserById };
  realSupabase.from = fake.from;
  realSupabase.rpc = fake.rpc;
  if (realSupabase.auth.admin) { realSupabase.auth.admin.updateUserById = fake.adminUpdateUserById; realSupabase.auth.admin.getUserById = fake.adminGetUserById; }
  Object.defineProperty(realSupabase, 'storage', { value: fake.storage, configurable: true, writable: true });
  return () => {
    realSupabase.from = orig.from;
    realSupabase.rpc = orig.rpc;
    if (realSupabase.auth.admin) { realSupabase.auth.admin.updateUserById = orig.update; realSupabase.auth.admin.getUserById = orig.get; }
    delete realSupabase.storage; // back to the real client's getter
  };
}
