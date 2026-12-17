# Test Summary Report — WinGames.club (branch `qa-suite`, 2026-12-18)

| Suite | Tool | Executed | Passed | Failed | Pass rate |
|---|---|---|---|---|---|
| Unit | Jest | 47 tests (3 files) | 47 | 0 | 100 % |
| Integration (existing) | node --test | 67 | 67 | 0 | 100 % |
| E2E | Cypress 15, Electron headless | 25 tests × 3 viewports = 75 runs (4 specs) | 75 | 0 | 100 % |
| Cross-browser smoke | Selenium | Chrome: 8 checks | 8 | 0 | 100 % |
| Manual test cases | xlsx | 45 designed | 38 Pass (verified by automation), 7 Not Run | 0 | — |

**Manual cases (`test-cases.xlsx`):** 45 total; cases are marked *Pass* only when an automated test above verifies them; the rest are *Not Run* (they need real payments, KYC uploads, two human players or admin UI). See the sheet for counts per status.

**Viewports:** iPhone X, iPad 2, 1280×800 — all passed.
**Browsers:** Chrome passed. Firefox skipped (not installed). Safari skipped (Safari › Develop › "Allow remote automation" must be enabled / `sudo safaridriver --enable`).
**Integration run:** executed against local Redis with fake Supabase (env overridden), so no live service was touched.
**Defects:** none found (see `bug-reports.md`).
**Not covered:** real payment/KYC flows, admin dashboard UI, in-game Ludo board (game is played in Ludo King; WinGames handles matchmaking/settlement), load testing.
**Exit criteria:** met for automated scope.
