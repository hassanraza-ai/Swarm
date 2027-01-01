# Swarm HQ companion

- **Base** — 27f0221fdbea3afcfa18af74edae3b46ef189054
- **Ready through** — 48282e9df03b41213eaf150238b5330d32c50669
- **Primary** — Integrate through the ready SHA with history intact. Restart all coordinators to pick up the additive github_limits table and new claim queries. No settings changes. Rebuild and run tests with PostgreSQL.
- **In progress** — M3 independent review. Hold reviewer dispatch until the GitHub submission receipt is confirmed for the current attempt on runs that opted into GitHub. Preserve local and unshared workflows. Editing workflow.ts review scheduling, mailbox.ts, PostgreSQL schema, github-issues.ts, GitHub and workflow tests, setup guidance and review consent text. Verify lost receipt recovery, repair attempt isolation and final acceptance.

## Verification

- **e3814d1** — Rechecked live bot identity, open issue number, type and marker before reading queued comments. npm run check, npm run build and npm test passed with SWARM_TEST_DATABASE_URL on PostgreSQL 17 (36 passed, zero skipped). Simulated GitHub responses and signed fixtures on one Linux host. A failed issue check left discussion unchanged and a later retry imported one reply. Each reply costs one extra issue GET. No live GitHub App or device pilot.

- **48282e9** — Shared rate-limit deadlines across issue publishing, incoming replies and scans. npm run check, npm run build and npm test with PostgreSQL 17 passed (37 passed, zero skipped). Simulated 403/429 responses, migration replay and delayed receipt reconciliation. Existing in-flight requests may finish. No live rate-limit test. Dashboard retry countdown remains open.
