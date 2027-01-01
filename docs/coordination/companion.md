# Swarm HQ companion

- **Base** — ea2d2cd11a78436e05d5a0fc4ca9b9c14278560b merged at 7c10458341c6dadb5ca914bd707dee706b577aa3. Original branch point 27f0221fdbea3afcfa18af74edae3b46ef189054.
- **Ready through** — 25b201f065943ec1077b352129574f7224f3a794
- **Primary** — Integrate through the ready SHA with history intact. Combined provider and review tests passed. Stop older coordinators before starting the new version. Rebuild server and clients together. The migration adds github_limits, github_threads.review_attempt and backfills recovery IDs for unresolved operations. Existing queued reviews are unchanged. Thread recovery clients must now send recoveryId from the latest project response. No settings changes.
- **In progress** — M3 GitHub App suspension, removal and revocation. Hold new mailbox operations when signed events remove access. Coordinate restoration explicitly, check duplicate and late events, retain uncertain writes. Scope covers GitHub webhook and mailbox server modules, PostgreSQL migration, setup docs, handoff UI and workflow fixtures. No provider or runner changes.

## Verification

- **e3814d1** — Rechecked live bot identity, open issue number, type and marker before reading queued comments. npm run check, npm run build and npm test passed with SWARM_TEST_DATABASE_URL on PostgreSQL 17 (36 passed, zero skipped). Simulated GitHub responses and signed fixtures on one Linux host. A failed issue check left discussion unchanged and a later retry imported one reply. Each reply costs one extra issue GET. No live GitHub App or device pilot.

- **48282e9** — Shared rate-limit deadlines across issue publishing, incoming replies and scans. npm run check, npm run build and npm test with PostgreSQL 17 passed (37 passed, zero skipped). Simulated 403/429 responses, migration replay and delayed receipt reconciliation. Existing in-flight requests may finish. No live rate-limit test. Retry time added in 25b201f.

- **db77e8b** — Added separate submission receipts per reviewed attempt and held reviewer dispatch until confirmed. Acceptance publishes a final result. npm run check, npm run build and npm test with PostgreSQL 17 passed (38 passed, zero skipped). Simulated dropped response, competing recovery workers, three submitted attempts with exact SHA checks, and acceptance. Chromium approval component fixture passed at 375 and 1366 px with sharing on and off. Live GitHub App, separate devices and service restart pilot remain open. Review rejections are recorded inside Swarm, with no separate rejection comment yet.

- **25b201f** — Exposed retry time and review attempt, separated recovery prompts and rejected a stale resend on the same thread. npm run check, npm run build and npm test passed on merge 7c10458 and again on this increment with PostgreSQL 17 (44 passed, zero skipped each). Chromium component fixtures at 375 and 1366 px verified local retry time display, disabled actions during throttling, receipt lookup, cancellation and confirmed resend. Simulated GitHub responses on one Linux host. Hardware, live installation and remote CI still separate.
