# Swarm HQ progress brief

[Roadmap and test log](swarm-hq.md) · [Issue #6](https://github.com/hassanraza-ai/Swarm/issues/6) · [Setup](setup.md) · [Offline demo and private pilot](../examples/csv-pilot/README.md)

**Assessment at the review transfer increment** · Roughly **25–35% of the engineering and validation effort remains**. This is a judgment about effort, with substantial uncertainty around integrations and hardware. Four of ten roadmap milestones have met their stated gates. Six have working components and outstanding requirements. Passing the automated suite cannot settle those six.

**Latest verification** · Type checking, production build and all 180 tests passed on Linux with SQLite and PostgreSQL 17, with no skips. The five CSV pilot tests passed again after adding a read-only preflight. Simulated Git loss moved one review between real CLI processes with both attempts preserved. Chromium checked every desk at widths of 375 and 1920 pixels, and retry controls at 375 and 1366 pixels. The desktop launcher test simulated opening a browser. The cross-machine pilot remains open.

## What an owner can do now

1. Open a local workspace on a PC or connect to a self-hosted company in a browser. Local packages use SQLite. Shared companies run a coordinator backed by PostgreSQL. A separate runner on each participating computer claims assignments.
2. Hire persistent employees, assign managers, create departments, save a team or start with a preset. Use one employee across projects and see where their capacity is booked. Place a restriction on repositories, work types or eligible computers.
3. Create a room per project. Navigate the 3D floor, focus individual desks and open the team wall. Switch to the company, department or personal board. Use search, recent rooms and pinned tabs. Keyboard and 2D controls remain available when graphics are disabled.
4. Assign a single task or let a lead propose a plan. Inspect dependencies, scope, verification commands, staffing and limits. Ask for a revision, approve, require independent review, compare two candidates or schedule recurring work. A failed branch can stay blocked while an independent branch runs.
5. Read and reply in Town Hall, hold a bounded meeting, inspect a timeline and follow a blocked decision. Pause the company, one computer or an employee. Preview the effect of a pause, transfer an eligible attempt or revoke access.
6. Review a local integration branch or inspect GitHub delivery evidence. Save a report or other non-code deliverable, review scoped knowledge and compare measured usage across the company. Estimates and missing usage are distinguished from known values.

## Completed roadmap gates

| Milestone | Demonstrated result | Boundary |
| --- | --- | --- |
| M2 · Company operations | The lead delegated work, the owner approved it, a reviewer rejected a defect and a repaired commit reached delivery. The room, company and desk cards agreed. | Deterministic local adapters. |
| M4 · Operational 3D office | The 3D wall and keyboard-only board recovered the same failed task and produced matching review results, attempt counts, checks and Git tree. | Browser automation and software WebGL. Hardware performance remains open. |
| M6 · Multiple projects and providers | Five projects shared a reviewer. After an interruption, four delivered while the fifth respected its attempt limit. An approved provider change and budget increase let it finish. | Isolated local processes and controlled adapters. |
| M7 · Knowledge and operations | Reused a team without copying source credentials, approvals or private wiki material. Recovered an attempt from history and checked decision, delivery and usage records. | Controlled projects. The scope does not include every optional future search or scheduling feature. |

## In progress and remaining acceptance

| Milestone | Working today | What must still happen |
| --- | --- | --- |
| M0 · Technical proof | Interactive rooms, pairing, GitHub login and issue integration code, replayable CSV demo. | Use two physical PCs and a disposable private GitHub setup. Measure sign-in prompts, connection recovery, issue latency and GPU performance. |
| M1 · Persistent employees | Stable IDs, manager relationships, restrictions, staffing history, roster reuse, transfers and offline package reopening. | Move one employee between real computers. Verify the same identity, card, history, permissions and remaining budget, with no duplicate work. |
| M3 · Cross-machine delivery | Private issue handoffs, incoming replies, authentication, recovery checks, revocation, branch transfer and draft PR verification. | On separate networks, restart mid-handoff and replay a webhook. Verify one answer, one imported observation, one accepted result and one PR against live GitHub. Test lost access and revoked devices. |
| M5 · Pilot and hardening | Hosted desktop installs and upgrades, database backup and restore, isolated workspace tests, recovery and onboarding guides. | A new owner must follow the guide unaided, locate a blocker and stop work. Check OS prompts, file associations, real data recovery, realistic load and independent users. |
| M8 · PC and mobile | Browser client, desktop installers, Android test APK, iOS simulator app, secure pairing, task links, local reminders and revocation logic. | Install on physical devices. Make one decision on each phone OS, observe one PC update and reject stale or revoked access. Verify cold and warm starts, network loss and notification permissions. |
| M9 · Product maturity | Owner and report viewer, configurable departments and room placement, a GitHub Projects file comparison, adapter protocol and local isolation drills. | Broaden human roles and hosted onboarding, validate independently operated companies and run a third-party adapter through the contract and export checks. Live Projects synchronization is outside the current snapshot feature. |

## Current work and limits

- **Primary engineer** · Rehearsed desktop upgrades, added the CSV exercise and integrated delivery checks. The new desktop action opens a confirmed HTTPS company address in the system browser. The local workspace stays open and runner enrollment remains separate. The pilot now generates each runner configuration and checks that the private source matches the expected starter before use.
- **Companion engineer** · Delivered branch recovery, draft PR creation, links to the verified commits and a camera adjustment for slow renderers. Transferred cards now show the destination computer on failure. Pause controls across rooms are in review. Retirement safeguards are in progress. The latest software-rendered run measured a 525 ms camera turn and about 2.7 frames per second at a 1920 × 1080 viewport with an 828 × 560 canvas. The laptop target is 30 frames per second with 20 employees. A physical integrated GPU has yet to be measured.
- **Two-runner rehearsal** · Two paired command-line processes shared a PostgreSQL service, recovered a lost submission response across service restart and delivered one accepted Git tree. Git used a local bare repository. A second run moved a failed review to another CLI process and charged both attempts to the original budget. The phone, GitHub API, issue posts and draft PR were simulated. [Reproduce it](../examples/csv-pilot/README.md#automated-two-runner-check).
- **GitHub** · Issues carry handoff records and human replies. The coordinator owns assignment state, leases, authority and decisions. A GitHub comment can supply context. An authenticated owner must approve or answer in Swarm. Runners need independent repository access. Signing in to HQ alone cannot grant permission to push.
- **Providers** · Codex, Claude Code, Gemini CLI, OpenCode with a local model, external process adapters and the offline reference are available. A small local model completed a constrained investigation. Scripted provider checks leave live model behavior, reliability and cost validation open. Attempt and time limits do not impose a universal dollar cap.
- **Mobile** · Current notifications are opt-in local reminders. The available iOS ZIP targets Simulator. A physical iPhone requires authorized device signing. The Android APK is a debug build. Store releases and a public hosting rollout have not been performed.

## Where the original vision exceeds the current app

- **Office design** · The current 3D headquarters is an interactive overview with clickable rooms, wall boards and desks. The concept art direction includes more detailed characters and specialized rooms. First-person navigation, extra floors, voice and VR were explicitly deferred.
- **Workplace communication** · Project Town Hall, GitHub discussions and bounded meetings are implemented. Separate company announcements, private employee messages and audience-specific department channels are still part of the broader plan.
- **Running untrusted work** · The current workflow expects trusted runners, repositories, adapters and commands. Git worktrees keep changes separate. Untrusted code needs an additional isolation boundary and scoped access before a hosted rollout.
- **Living on GitHub** · The login and issue handoff code needs a configured GitHub App. Source access and delivery rely on the runner’s Git credentials and publisher’s GitHub CLI. Self-service installation onboarding, automatic mirroring of every status and live Projects updates remain beyond the current setup.
- **Built versus released** · The shared service is self-hosted. No public deployment, paid model usage, store submission or merge to main is part of this increment.

## Development builds with verified hosted runs

The Mac build is from [bcec087](https://github.com/hassanraza-ai/Swarm/commit/bcec087) and predates the shared-HQ menu. The Windows, Linux and mobile builds are from [3021b11](https://github.com/hassanraza-ai/Swarm/commit/3021b11). Sign in to GitHub to download them.

| Target | Build and evidence |
| --- | --- |
| [Windows x64](https://github.com/hassanraza-ai/Swarm/actions/runs/53299396821/artifacts/18466033187) and [Linux x64](https://github.com/hassanraza-ai/Swarm/actions/runs/53299396821/artifacts/18464999851) | Hosted machines installed 0.1.0, upgraded to 0.2.0-dev.1, reopened the original project twice and uninstalled the application. The catalog and history survived. |
| [macOS ARM64](https://github.com/hassanraza-ai/Swarm/actions/runs/53267683394/artifacts/18453448499) | Replaced the app from the ZIP, reopened twice, moved the app aside and checked retained history. |
| [Android](https://github.com/hassanraza-ai/Swarm/actions/runs/53299390109/artifacts/18466835953) and [iOS Simulator](https://github.com/hassanraza-ai/Swarm/actions/runs/53299390109/artifacts/18467390001) | Hosted build and emulator or simulator launch checks passed. CI also checked unsigned iOS device compilation. |

## Next proof that matters

Run the [private reports pilot](../examples/csv-pilot/README.md) from end to end. Have a new operator connect both PCs and reach the first assignment in under 15 minutes. They should identify a blocker and the required decision within 30 seconds. Time service updates separately from GitHub delivery. The service target is under two seconds at p95. The roughly one-second loopback measurement needs confirmation across real networks.

Capture the approval revision, accepted task SHA, PR head and target, receipt counts, device revocation result, measured latency and any failure. Keep private identifiers and secrets out of public evidence. Resolve failures and rerun the affected checks before closing a milestone.
