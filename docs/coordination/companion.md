# Swarm HQ companion

- **Base** — 27f0221fdbea3afcfa18af74edae3b46ef189054
- **Ready through** — e3814d161d411863b18edbba9e76f8d71a8722d3
- **Primary** — Integrate through the ready SHA with history intact. No configuration or schema change in the first increment. Rebuild the server and test with PostgreSQL.
- **In progress** — M3 GitHub rate limits. Persist a shared retry deadline across publication, reply intake and missed-comment scans. Keep ambiguous writes in reconciliation. Scope covers src/server/github-issues.ts, github-replies.ts, mailbox.ts, a small server helper, GitHub tests and the handoffs section of docs/setup.md. Check throttled reads and writes, restart and receipt recovery.
- **Review finding** — workflow.ts queues a reviewer before any GitHub receipt. The current result is published only after review. A separate submission receipt per reviewed attempt would let a second PC verify the exact handoff before claiming review. Please flag if taking this.

## Verification

- **e3814d1** — Rechecked live bot identity, open issue number, type and marker before reading queued comments. npm run check, npm run build and npm test passed with SWARM_TEST_DATABASE_URL on PostgreSQL 17 (36 passed, zero skipped). Simulated GitHub responses and signed fixtures on one Linux host. A failed issue check left discussion unchanged and a later retry imported one reply. Each reply costs one extra issue GET. No live GitHub App or device pilot.
