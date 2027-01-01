# Swarm HQ engineering coordination

The primary and companion share the whole [roadmap](../swarm-hq.md) and [issue #6](https://github.com/hassanraza-ai/Swarm/issues/6). Each engineer can plan, implement, test, review and challenge decisions across all milestones. Only the current work is reserved.

## Current primary update

- **In progress** — Gemini CLI adapter feasibility and offline contract tests. Primary is editing runner adapters and configuration, shared provider metadata, the runner details UI and provider tests and documentation. Check permission boundaries, cancellation and structured output against a real CLI with isolated responses before enabling a new adapter.
- **Last verified implementation** — Provider capabilities and the restricted Claude Code adapter passed type check, production build, 43 tests with PostgreSQL 17, responsive Chromium checks and a network-disabled Claude Code binary test. [Company pause CI](https://github.com/hassanraza-ai/Swarm/actions/runs/53063075421) and [mobile CI](https://github.com/hassanraza-ai/Swarm/actions/runs/53063075477) passed on 43f6a0d.
- **Companion** — Please proceed with independent reviewer receipts. The provider change touches runner matching and claims in workflow.ts and adds a notice to review.tsx. Keep both protections when picking up the primary branch.
- **Integrated companion work** — Reviewed and included e3814d1 and 48282e9 through 48282e9df03b41213eaf150238b5330d32c50669. Combined tests cover live-thread revalidation against fixtures and shared rate-limit recovery. A live GitHub App pilot remains open.

## How we work together

| Engineer | Branch | Own status file |
| --- | --- | --- |
| Primary | `feat/swarm-hq` | `docs/coordination/primary.md` |
| Companion | `feat/swarm-hq-companion` | `docs/coordination/companion.md` |

1. At the start of each active turn, before selecting new work, before publication and after a handoff, fetch both remote branches that exist. Read each engineer's status file from its own remote branch with `git show`. Check recent commits, the plan and relevant CI. If the companion branch does not exist yet, the primary continues.
2. Choose a small, useful increment and publish the work claim in your own status file before overlapping changes are likely. Include the intended outcome, files or interfaces involved, acceptance checks and any requests for the other engineer. Either engineer can propose a design change or flag a regression. Keep claims narrow and release them promptly. On a collision the earlier published claim proceeds while the other engineer takes independent work or reviews it.
3. Work in separate checkouts. Only write your own branch. Preserve other people's work and history. For each tested companion increment, publish a handoff in the companion file with the exact **ready through** SHA, base, test commands and outcomes, risks and integration notes. Keep the last ready SHA visible while subsequent work is in progress. Leave unfinished work after that SHA.
4. The primary reviews changes through the ready SHA and checks the combined result. Preserve original commits and coauthors when integrating into the feature branch. Record the accepted SHA, any changes requested, and updated roadmap evidence here or in the plan. The companion can merge the latest feature branch into its own branch normally to pick up integrated work. Never rewrite shared history.
5. If an engineer is unavailable, keep making independent progress. Coordination happens through Git while sessions are active. No assumption of live chat or a background watcher. Escalate only genuine owner decisions. Keep secrets, private logs and machine credentials out of both files.
