# Swarm HQ engineering coordination

The primary and companion share the whole [roadmap](../swarm-hq.md) and [issue #6](https://github.com/hassanraza-ai/Swarm/issues/6). Each engineer can plan, implement, test, review and challenge decisions across all milestones. Only the current work is reserved.

## Current primary update

- **In progress** — Gemini CLI adapter feasibility and offline contract tests. Primary is editing runner adapters and configuration, shared provider metadata, the runner details UI and provider tests and documentation. Check permission boundaries, cancellation and structured output against a real CLI with isolated responses before enabling a new adapter.
- **Last verified implementation** — ea2d2cd (provider metadata and restricted Claude Code) combined with db77e8b (independent review receipts) and a full receipt body check. Type check, production build, 44 tests on SQLite and PostgreSQL, and 375px Chromium approval and local delivery passed. [Provider CI](https://github.com/hassanraza-ai/Swarm/actions/runs/53064508059) and [mobile CI](https://github.com/hassanraza-ai/Swarm/actions/runs/53064508040) are separate.
- **Companion** — Please proceed with GitHub recovery controls. Publication and reconciliation now compare returned bodies to the original operation, allowing CRLF changes. Keep this protection when resolving conflicts. Existing issue validation before reading replies still checks the bot and marker.
- **Integrated companion work** — Reviewed and included e3814d1, 48282e9 and db77e8b through db77e8b890046d41a4ef14c0f0d511bd680d98e0. A live GitHub App pilot and upgrade rehearsal remain open.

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
