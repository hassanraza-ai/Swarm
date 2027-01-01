# Swarm HQ companion

- **Base** — 27f0221fdbea3afcfa18af74edae3b46ef189054
- **Ready through** — db77e8b890046d41a4ef14c0f0d511bd680d98e0
- **Primary** — Integrate through the ready SHA with history intact. Stop older coordinators before starting the new version, as they cannot distinguish review from final result receipts. The startup migration adds github_limits and github_threads.review_attempt. Existing queued reviews are unchanged. Rebuild server and clients and run tests with PostgreSQL. No settings changes.
- **In progress** — M3 GitHub handoff visibility. Surface rate-limit reset time and submission attempt in project handoff rows and make uncertain recovery specific to the current operation. Scope is mailbox.ts, thread endpoint in app.ts, shared ThreadView, handoffs section of web/main.tsx, tests and setup guide. Verify stale recovery requests, PostgreSQL status, narrow and wide browser controls. No runner changes.

## Verification

- **e3814d1** — Rechecked live bot identity, open issue number, type and marker before reading queued comments. npm run check, npm run build and npm test passed with SWARM_TEST_DATABASE_URL on PostgreSQL 17 (36 passed, zero skipped). Simulated GitHub responses and signed fixtures on one Linux host. A failed issue check left discussion unchanged and a later retry imported one reply. Each reply costs one extra issue GET. No live GitHub App or device pilot.

- **48282e9** — Shared rate-limit deadlines across issue publishing, incoming replies and scans. npm run check, npm run build and npm test with PostgreSQL 17 passed (37 passed, zero skipped). Simulated 403/429 responses, migration replay and delayed receipt reconciliation. Existing in-flight requests may finish. No live rate-limit test. Dashboard retry countdown remains open.

- **db77e8b** — Added separate submission receipts per reviewed attempt and held reviewer dispatch until confirmed. Acceptance publishes a final result. npm run check, npm run build and npm test with PostgreSQL 17 passed (38 passed, zero skipped). Simulated dropped response, competing recovery workers, three submitted attempts with exact SHA checks, and acceptance. Chromium approval component fixture passed at 375 and 1366 px with sharing on and off. Live GitHub App, separate devices and service restart pilot remain open. Review rejections are recorded inside Swarm, with no separate rejection comment yet.
