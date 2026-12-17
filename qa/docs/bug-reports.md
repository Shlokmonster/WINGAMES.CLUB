# Bug Reports

**No product defects were observed during this test cycle.** All 75 Cypress runs, 47 Jest tests, 8 Selenium checks (Chrome) and 67 integration tests passed against the current code.

Issues encountered that were **test-environment / test-script problems, not product bugs** (all resolved or noted):
- Selenium click failed because the 2.3 s splash overlay covered the page after a full reload → test now waits for `.splash` to disappear (expected app behaviour).
- Firefox not installed and Safari "Allow remote automation" disabled on the test machine → those browsers not run.

| ID | Title | Severity | Priority | Status |
|---|---|---|---|---|
| — | none | — | — | — |

Bug life cycle used for future defects: New → Assigned → Open → Fixed → Retest → Verified → Closed (or Reopened / Rejected / Deferred).
