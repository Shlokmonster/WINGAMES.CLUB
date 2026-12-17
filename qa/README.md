# WinGames QA suite

Everything here is test-only; no app source is modified and no live service is contacted.

```
cd qa && npm install
npm run test:unit         # Jest (pure logic)
npm run test:e2e          # Cypress, headless Electron, 3 viewports (starts Vite on :5199 with FAKE backend URLs)
npm run test:selenium     # Selenium smoke; QA_BROWSERS=chrome,firefox,safari (default) — missing browsers are skipped
npm run qa                # unit + e2e + selenium
npm run test:integration  # existing 67 tests in ../tests (needs local Redis)
```
Integration tests: run from repo root with fake Supabase env so nothing live is reachable:
`REDIS_URL=redis://localhost:6379 VITE_SUPABASE_URL=http://127.0.0.1:54321 VITE_SUPABASE_ANON_KEY=x SUPABASE_SERVICE_ROLE_KEY=x PORT=3987 npm test`

| Path | Contents |
|---|---|
| `unit/` | Jest tests |
| `cypress/e2e/`, `cypress/support/e2e.js` | E2E specs + network stubs (`stubBackend`, `visitSignedIn`) |
| `scripts/` | dev-server launcher, Cypress & Selenium runners, test-case generator (`build_test_cases.py`) |
| `docs/` | test plan, test cases (xlsx/csv), bug reports, summary report |
| `.github-workflow-example.yml` | sample CI |

Notes: Safari needs `sudo safaridriver --enable` once; Firefox needs geckodriver + Firefox installed.
