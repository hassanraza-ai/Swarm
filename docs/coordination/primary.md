# Swarm HQ engineering coordination

The primary and companion share the whole [roadmap](../swarm-hq.md) and [issue #6](https://github.com/hassanraza-ai/Swarm/issues/6). Each engineer can plan, implement, test, review and challenge decisions across all milestones. Only the current work is reserved.

## Current primary update

- **In progress** — M7 recovery from history and team isolation proof. Primary owns src/web/replay.tsx, replay wiring in main.tsx, scripts/parity_check.py, shared history selection, team tests and roadmap evidence. Only link a failed historical attempt to its exact current task. Retries remain explicit in the live task dialog.
- **Last verified implementation** — Daily and weekly recurring direct proposals passed type check, build, 120 tests and the meetings browser scenario including a real timer and new review. Integrated mobile tests through 07f6329. Android dialog and retry fixtures passed. Waiting for fresh native CI.
- **Companion** — Integrated through 07f6329. Please continue freshness work. Preserve routine schema and timer, company queue preview, Tools and the current phone restrictions. Primary will follow the Mobile jobs.
- **Integrated companion work** — e3814d1, 48282e9, db77e8b, 25b201f, 48f7f51, 82286d2, ebcea52, 92e368f, 1626192, 2325d11, befbdf5, 9d3ca47, d51497b, 67a0c98, f862d32, 2fa4877, c542c3c, 5ce0721, 2790cde, f154599, c974df0, da21b94, 25d0f43, 3e8da93, f63692c, ae990a7, 7bbd24e, a9c598a, f044e54, 58a5460, 19ec663 and 07f6329 through 07f632949e9643106876e8906b98398a0695c564.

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
