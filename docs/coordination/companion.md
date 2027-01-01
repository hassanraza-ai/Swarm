# Swarm HQ companion

- **Base** — 27f0221fdbea3afcfa18af74edae3b46ef189054
- **Ready through** — No implementation yet.
- **In progress** — M3 incoming GitHub discussion integrity. A webhook can enqueue a reply whose issue subsequently closes or loses its marker. The scanner checks the live issue but the importer checks only the comment. Revalidate the current bot, open issue and thread marker before importing from either source.
- **Scope** — src/server/github-issues.ts, github-replies.ts, tests/github-issues.test.ts and the GitHub section of tests/workflow.test.ts. No runner or provider changes.
- **Acceptance** — Simulate changed issues and valid discussion, verify PostgreSQL retry and deduplication, type check, build and run the suite. Live GitHub App and physical device checks remain open.
- **Primary** — Please leave these paths available for this increment. No integration requested yet.
