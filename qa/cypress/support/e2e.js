// Every network call the app can make is stubbed here. Nothing reaches a real Supabase / backend / payment service.
const SB = 'http://127.0.0.1:54321';   // fake Supabase URL injected by scripts/run-e2e.mjs
const API = 'http://127.0.0.1:3999';   // fake backend URL

export const VIEWPORTS = [['iphone-x', 'mobile'], ['ipad-2', 'tablet'], [[1280, 800], 'desktop']];

export const SUMMARY = {
  balance: 250, totalDeposited: 0, totalBet: 0, bonusReceived: 50, playThroughLeft: 0,
  needsQualifyingDeposit: true, kycStatus: 'none', canWithdraw: false, minWithdrawal: 150, kycRequiredAbove: 500,
};

const reply = (req, rows) => {
  const single = String(req.headers.accept || '').includes('vnd.pgrst.object');
  req.reply({ statusCode: 200, body: single ? (rows[0] ?? null) : rows });
};

export function stubBackend({ summary = SUMMARY } = {}) {
  // NB: Cypress checks the most recently defined intercept first, so catch-alls go first.
  cy.intercept(`${SB}/rest/v1/**`, (req) => { if (req.method === 'GET') reply(req, []); else req.reply({ statusCode: 201, body: [] }); }).as('sbRest');
  cy.intercept(`${SB}/auth/v1/**`, { statusCode: 400, body: { error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials' } }).as('sbAuth');
  cy.intercept(`${SB}/rest/v1/wallets*`, (req) => reply(req, [{ user_id: 'u-qa', balance: 250 }]));
  cy.intercept(`${SB}/rest/v1/profiles*`, (req) => reply(req, [{ id: 'u-qa', username: 'qa_tester', avatar_url: null, referral_code: 'QA1234', is_admin: false }]));
  cy.intercept(`${SB}/auth/v1/user*`, { statusCode: 200, body: { id: 'u-qa', email: 'qa@example.test', aud: 'authenticated' } });
  cy.intercept(`${API}/api/stats`, { body: { online: 12, openBattles: 3, liveBattles: 2, wonToday: 45000 } });
  cy.intercept(`${API}/api/wallet/summary`, { body: summary });
  cy.intercept(`${API}/socket.io/**`, { statusCode: 200, body: '' });
  cy.intercept(`${API}/api/withdrawals`, { statusCode: 200, body: { ok: true } }).as('withdraw');
}

/** Pretend a user is signed in by seeding the session supabase-js reads from localStorage. */
export function signIn() {
  const session = {
    access_token: 'qa.fake.token', refresh_token: 'qa-refresh', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: 'u-qa', aud: 'authenticated', role: 'authenticated', email: 'qa@example.test', created_at: new Date().toISOString() },
  };
  cy.window().then((w) => w.localStorage.setItem('sb-127-auth-token', JSON.stringify(session)));
}

export function visitSignedIn(path) {
  cy.visit(path, { onBeforeLoad: (w) => w.localStorage.setItem('sb-127-auth-token', JSON.stringify({
    access_token: 'qa.fake.token', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: 'u-qa', aud: 'authenticated', role: 'authenticated', email: 'qa@example.test', created_at: new Date().toISOString() },
  })) });
}
