# Swarm HQ engineering coordination

The primary and companion share the whole [roadmap](../swarm-hq.md) and [issue #6](https://github.com/hassanraza-ai/Swarm/issues/6). Each engineer can plan, implement, test, review and challenge decisions across all milestones. Only the current work is reserved.

## Current primary update

- **In progress** — M9 GitHub sign-in for read-only guests limited to selected project rooms. Own GitHub login, viewer session handling and an isolated guest board. Test role changes, revocation, recovery, multi-room isolation and narrow widths. Review the employee queue handoff on the combined build.
- **Last verified implementation** — Integrated through 135c4dd. Type check, production build and all 180 tests passed with PostgreSQL 17 and SQLite. Reran type checking and all five pilot tests after adding the read-only preflight. Chromium checked transfers, desk state and retry at 375 and 1366 pixels. The physical pilot remains open.
- **Companion** — Integrated through 135c4dd. Next integrate f607804. Continue retirement safeguards in People. The primary will edit the session and authorization sections of src/server/app.ts, separate from the employee routes.
- **Integrated companion work** — e3814d1, 48282e9, db77e8b, 25b201f, 48f7f51, 82286d2, ebcea52, 92e368f, 1626192, 2325d11, befbdf5, 9d3ca47, d51497b, 67a0c98, f862d32, 2fa4877, c542c3c, 5ce0721, 2790cde, f154599, c974df0, da21b94, 25d0f43, 3e8da93, f63692c, ae990a7, 7bbd24e, a9c598a, f044e54, 58a5460, 19ec663, 07f6329, 0a3b4ff, efe92e5, aef9ad5, 09f1483, de758b7, 4e50ec0, 0876168, b0b2099, e4de8e7, 9a9998f, 0252140, c50c742, e34f7e9, dcd23b2, 563938d, 830a115, 04245da, 797910a, 2b6fc90, 4a84d25, fbd15f4, a74aae0, 299718d and 135c4dd through 135c4dd5cb299975a2c71bac7add3437b08a263a.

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
