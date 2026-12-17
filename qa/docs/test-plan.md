# WinGames.club — Test Plan

## 1. Scope
**In scope:** signup/login & route guards, wallet (balance, deposit, withdraw rules), KYC rules, quick-match matchmaking, ready state & fee deduction, reconnect (Redis-backed 30 s grace), result reporting & admin settlement (winner 2×, refund, 2 % referral), admin access control, responsive UI.
**Out of scope:** real UPI payments, real KYC document verification, production Supabase data, load/performance, security penetration testing.

## 2. Approach
| Level | Tool | What |
|---|---|---|
| Unit | Jest | Pure logic: formatting, wallet ledger math, settlement state machine, storage-path/ownership checks, room codes, rule constants |
| Integration | `node --test` (existing, 67 tests) | Express + Socket.IO + Redis with in-memory fake Supabase |
| E2E UI | Cypress | Landing, auth, lobby, wallet — all Supabase/API/socket calls stubbed with `cy.intercept` |
| Cross-browser smoke | Selenium WebDriver (JS) | Landing/auth/guards in every available browser |
| Manual | `test-cases.xlsx` | 45 cases incl. those needing real payments/sockets/two humans |

Test design techniques: boundary-value (₹99/₹100, ₹150, ₹500, balance = debit), equivalence partitioning (phone formats), state-transition (result states), negative testing, error guessing.
**Safety rule:** tests never contact live Supabase, payments or KYC. The dev server is started with fake `VITE_SUPABASE_URL`/`VITE_BACKEND_URL`; integration tests use local Redis + fake Supabase.

## 3. Environments
macOS, Node 25, Vite dev server (127.0.0.1:5199), local Redis, Cypress 15 (Electron), Selenium 4.

## 4. Browsers & devices
Cypress viewports: iPhone X (375×812), iPad 2 (768×1024), Desktop 1280×800. Selenium: Chrome, Firefox, Safari where drivers work.

## 5. Entry criteria
Build compiles (`vite build`/dev server starts); dependencies installed; local Redis reachable for integration tests; requirements in `src/config/site.js` agreed.
## 6. Exit criteria
100 % of automated tests pass; no open Critical/High defects; every High-priority manual case executed; test summary report published.

## 7. STLC phases
1. Requirement analysis (README, `site.js` rules, server rules) → 2. Test planning (this doc) → 3. Test case design (`test-cases.xlsx`) → 4. Environment setup (fake backend, Redis) → 5. Execution (`npm run qa`) → 6. Defect reporting (`bug-reports.md`, life cycle New→Assigned→Open→Fixed→Retest→Verified→Closed) → 7. Closure (`test-summary-report.md`).
