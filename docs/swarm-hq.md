# Swarm HQ · Run several agent teams from one place

[Tracking issue #6](https://github.com/hassanraza-ai/Swarm/issues/6) · [Implementation checklist](#7-delivery-plan) · [Release tests](#8-release-scorecard)

This is the implementation plan. Unchecked items describe intended behavior. The scope includes PC, browser, iOS and Android clients. The first user manages several simultaneous projects across at least two machines.

## North star

Open HQ and identify which team needs help. Jump from the Website room into Research, respond to a blocker on the phone, then return to the same Website employee, task and draft. Work keeps running through the switch. Inspect why an assignment changed, who can act, what it cost and where the verified result lives.

Two workflows have equal priority.

* **Many hands, one goal.** A lead defines the contract, specialists implement independent parts, a reviewer verifies the integrated artifact and a publisher prepares delivery.
* **Independent queues.** Agents work on unrelated tasks in different rooms. An employee may serve multiple projects, with one shared capacity limit. Pausing one room leaves other queues running. A shared specialist appears at a desk in the active room and as booked elsewhere in other rooms.

## Product contract across clients

| Surface | User journey | Acceptance |
| --- | --- | --- |
| PC app | Install Electron on Windows, macOS or Linux. Open a local package or join a company. Enroll an optional background runner and inspect local worktrees, terminals and diffs. | Package, launch, reopen after restart and quit safely. Distinguish a closed window from a stopped runner. Show the effect of shutdown on leases. |
| Browser | Open the same dashboard against a local or shared service. Link directly to a project, task or employee. | No Node access from the page. Switching views preserves selection. Local-only mode remains possible without sign-in. |
| iOS and Android app | Ship an installable web app first, then package the shared mobile client with Capacitor for native handoff, secure session storage and notifications. Pair with an HTTPS coordinator. | Test install, cold launch, touch targets, safe areas, deep links, revoked access, offline/reconnect and approval replay on each platform. Phone management works without a local Git checkout. |
| Headless PC | Pair the CLI once, declare allowed workspaces and capabilities, and claim work while the UI is closed. | A revoked machine loses access. A restarted runner reconciles unfinished jobs before claiming more. |

Mobile starts at Inbox with Projects, People and Activity one tap away. Show objective, current revision, scope, diff summary and risk before approving. Require a fresh server check for writes. Offline mode can show a clear disconnected state and retain unsent drafts privately. Never silently submit a stale approval. Cache static assets only. Clear user data on sign-out. Notifications are opt-in and omit private task text. Release signing, store submission and hosted deployment are distinct from generating test builds.

## The operating model

### Navigation and rooms

An organization owns a headquarters, shared departments and one addressable room per project. Start with rooms on one floor. Add floors and buildings when the room list needs grouping. The room is a filtered view over company records. Changing rooms never starts, stops or moves a process.

- Keep HQ and recent projects within reach. Support pinned tabs, search, keyboard switching, direct links and a compact phone picker. Remember camera, selected desk, board filters, conversation draft, unread position and workspace tab per user and project. Restore safely after projects close or access changes.
- Offer Office, Boards, Workspace and Overview views. A command palette searches across authorized records. Commands like “pause all except Website” preview affected jobs, permissions and cost before execution.
- Rank the executive inbox by urgency, number of downstream blockers and age. Group duplicates. Include decisions, disagreements, failed checks, offline machines, expiring budgets and review requests. Show the cause, attempted fixes, affected work and choices. Route every action back to its source.
- Keep an append-only activity timeline with actor, project, attempt, reason and artifact links. A time slider reconstructs prior state from checkpoints and recorded events. Historical views are read-only. Restores create new audited revisions.

### Employees and runtime contracts

Keep a stable employee ID and a separate project membership for each role. The org chart controls escalation. Machine eligibility controls execution. Joining a second project never shares the first project's private context. A shared design or QA department can accept work from several rooms.

- Start with reusable employee templates and team presets for a solo assistant, startup, web agency, software team and research lab. Save custom roles and clone workflows, board configuration and permitted knowledge. Exclude secrets, chats, approvals and in-flight jobs. Revalidate access after cloning.
- Give each adapter a capability manifest for start, stream, cancel, resume, prompt, permissions, usage, artifacts and structured results. Preserve the reference and Codex adapters. Add Claude Code, Gemini CLI, OpenCode, local models and a documented custom process interface in separate contract-tested steps. Verify vendor-specific behavior before exposing controls.
- A workspace combines chat, sanitized live output, tasks, changes, permitted context, history, usage and settings. Permit pausing, redirecting, requesting independent review and switching provider or PC only when supported. Otherwise stop at a checkpoint and create a fresh session from a handoff.
- Every handoff records objective, approved constraints, progress, failures, decisions, repository and SHA or artifact digest, test evidence, remaining criteria and next action. Never require access to private reasoning or provider session internals.

### Execution choices

| Mode | Mechanism | Failure test |
| --- | --- | --- |
| Direct | Owner assigns a bounded task to an employee. | Reject assignments outside employee or machine policy. |
| Managed | Lead proposes a dependency graph, contracts and reviewer. Use deterministic scheduling for routine allocation. | Block cycles and overlapping edits. A failed subtree leaves independent work running. |
| Department | Directors coordinate approved goals across managers and shared specialists. | Bound delegation depth and spend across descendants. |
| Compare | Explicitly reserve budget for independent attempts, isolate worktrees and use a separate evaluator against a visible rubric. | No automatic integration on a tie or insufficient evidence. |
| Recurring | Schedule issue triage, CI follow-up, documentation checks and reports with bounded retries and an off switch. | Duplicate events or a restart produce one assignment per occurrence. |

Autonomy runs from observe, through approval per action, supervised execution of approved tasks (default), delegated planning within scope and ongoing objectives. The strictest organization, project, employee and device restrictions win. Agents cannot widen their own permissions. Pause and revoke override scheduling. Require explicit approval for expanded scope, credentials, release and destructive operations.

### Communication, learning and costs

Route company announcements, department channels, project threads, direct messages and review requests by audience. Meetings require an agenda, participants, round cap, time/spend cap and expected artifact. Archive dissent and the decision separately. Avoid automated replies to automated chatter.

Maintain organization, department, project, employee and temporary task memory. Retrieve only authorized relevant entries with source, revision, owner, expiry and trust status. Promote proposals into verified runbooks through review. Test stale knowledge, cross-project leakage, export and deletion. Start with indexed text search. Add semantic retrieval only after measuring misses.

Record usage and reservations by provider, attempt, employee, department, project and company. Show unknown subscription costs explicitly. Report accepted deliverables, rework rate, elapsed time, critical path, blocked time and utilization. An optional scheduler can use measured capability, cost, capacity and previous outcomes subject to policy. A non-code deliverable can be a versioned report, design or dataset with acceptance evidence and no Git dependency.

**First release demo** — Sign in on two computers. Give a manager the goal “Add CSV export to the reports page.” Watch a developer implement it on PC A and a reviewer test it on PC B. Answer a question from GitHub on a phone. Return to the office and see the same answer, test evidence and one PR. Pause either machine and recover without duplicating work.

[Office](#1-the-office) · [Management](#2-how-the-company-runs) · [Boards](#3-one-task-many-views) · [GitHub](#4-github-as-the-company-mailbox) · [Stack](#5-technical-design) · [Roadmap](#7-delivery-plan) · [Decisions](#9-starting-decisions)

## 1. The office

Open on a three-quarter view of a small, original, stylized 3D headquarters. A cutaway roof reveals people, rooms, readable nameplates and wall boards. The camera moves from building → department → desk. Keep a persistent **Needs me** inbox, search and a switch between Office, Boards, People and Activity. A deep link should open a task with its desk highlighted.

```text
┌───────────────────────────────┬───────────────────────────────┐
│ Boardroom                     │ Review lab                    │
│ Goals · plan approval · costs │ Test runs · PRs · sign-off    │
├───────────────────────────────┼───────────────────────────────┤
│ Engineering                   │ Manager's office              │
│ [Dev 1] [Dev 2] [QA]          │ Staffing · blockers · handoffs│
│ Team board on the back wall   │ Decisions waiting for owner   │
├───────────────────────────────┴───────────────────────────────┤
│ Lobby · company board · Town Hall · connected PCs            │
└───────────────────────────────────────────────────────────────┘
```

| Place | What the owner sees and can do |
| --- | --- |
| Lobby | Scan goals, blocked projects, pending approvals, last sync and available computers. Select an alert to fly straight to the responsible employee. |
| Desk | Open a side panel with the agent's role, manager, current task, personal queue, assigned machine, permitted tools, recent evidence, cost and last update. Ask, pause, inspect changes or request reassignment. |
| Boardroom | Compare a proposed plan with the last approved revision. Inspect dependencies, staffing and spending limits. Approve, narrow scope or send it back with a reason. |
| Team wall | Filter by owner, milestone, priority or blocker. Drag a card to propose a valid transition. Explain unmet conditions inline. |
| Review lab | Inspect diffs, test output and failed criteria. Request changes or open the exact GitHub review. |
| Town Hall | Read threaded project updates. Start a time-limited discussion with selected roles and finish with a decision, owner and follow-up task. |

**Make activity truthful.** A seated employee typing means a live implementation job. Reviewing shows a diff at the desk. Waiting shows a labeled question, blocked shows the dependency, and lost contact shows a faded seat with the last heartbeat. A meeting animation only follows an actual discussion session. No background model calls to make the floor look busy. An agent can keep its desk when its assigned computer changes.

**Interaction rules.** Single-click selects, double-click focuses, Escape returns, search jumps directly. Use HTML for text and controls and 3D for spatial context. Preserve selection across views. Keyboard navigation, screen-reader labels, status icons with text, reduced motion and a complete 2D workflow ship together. Load the board first on low-power devices. Defer walk mode, multiple floors, custom furniture, voice and VR until the core loop works.

## 2. How the company runs

Separate a **person** (GitHub user), **employee** (persistent agent profile), **role** (responsibilities and authority), **runner** (trusted computer) and **job** (one execution attempt). A model change or a laptop going offline must never erase an employee's history.

| Role | Owns | Authority and limits |
| --- | --- | --- |
| Human owner | Mission, policy, repositories, budget and release | Approves plans and scope changes, enrolls or revokes devices, pauses the company and controls merge. |
| Manager agent | Breaks goals into projects, milestones and tasks | Proposes staffing, resolves routine dependencies and reassigns within approved scope. Escalates conflicts, new permissions and overruns. |
| Team lead | Technical approach, workload and quality | Splits approved work, proposes reviewers and coordinates handoffs. Can be combined with manager in a small team. |
| Specialist | A bounded deliverable | Works in an isolated checkout with permitted tools. Posts evidence, asks questions and requests review. |
| Reviewer / QA | Independent acceptance checks | Tests the submitted SHA against criteria, returns actionable failures or records a pass. Cannot approve its own work or bypass GitHub review rules. |
| Publisher service | Integration and delivery | Creates or updates one draft PR for the approved generation after verification. Cannot merge by default. |

**Hiring.** Pick a role template, define responsibilities, assign a manager and desk, select an adapter/model and eligible PCs, set allowed repos, paths, tools, time and cost caps, then run a capability check. Start with Manager, Developer and Reviewer. Pause or retire an employee by draining jobs, transferring owned cards and retaining history. Reject reporting cycles and unbounded delegation.

**Operating rhythm**
1. Owner submits a goal with scope, acceptance criteria and a budget. Manager investigates, drafts a dependency graph and requests critique. The owner approves a specific revision and base commit.
2. Scheduler considers only ready tasks with satisfied dependencies, compatible online PCs, available budget and allowed tools. Rank by priority then age. Default to one active assignment per employee and a configurable device concurrency cap.
3. Workers receive the approved brief, relevant decisions and scoped context. Before parallel execution, flag overlapping file ownership. Serialize conflicting changes or require integration review.
4. A blocker pauses the affected branch of work. Ask the lead, then the manager, then the human for unresolved policy, cost or scope questions. Send one consolidated alert per blocker. Unrelated tasks continue.
5. Independent review checks the exact output. A failed check returns a card with the failing criterion. After two unsuccessful repair cycles, escalate. Recheck the integrated branch before publishing. Changed scope or base invalidates affected approvals.
6. Produce a daily digest from recorded events on demand or at an opted-in cadence. Include delivered work, decisions due, blocked time, spend and links. Keep accepted decisions and verified runbooks as scoped memory with sources and expiry. Keep private scratch work out of shared memory.

## 3. One task, many views

| View | Default content |
| --- | --- |
| Company | Objectives, milestones, progress by accepted deliverables, risks, budget and decisions |
| Department / project | Backlog, Ready, Doing, Blocked, Review, Done with dependency and workload filters |
| Personal desk | Now, Next, Waiting, Reviews requested and Completed for one employee across authorized projects |
| Owner inbox | Plan approvals, questions, budget exceptions, offline assignments and release decisions |

Use one stable task ID across every view. A card carries objective, project, approved revision, role, employee, priority, dependencies, acceptance criteria, budget, attempt, evidence, GitHub links and change history. Personal means filtered by assignment. Access control is enforced separately. Private notes stay outside repository-visible comments.

**Transitions** — Backlog → Ready requires approved scope and resolved dependencies. Ready → Doing requires an active lease. Doing → Review requires an artifact and evidence. Review → Doing records requested changes and starts a new attempt. Any active task can block with a reason and resume point. Done requires accepted evidence for the current SHA. Track release separately as draft, open, merged or abandoned. Cancellation retains evidence and stops dependent jobs for replanning. A board drag, GitHub edit and runner completion all pass through the same checks.

**Example** — The manager creates “Define CSV columns,” “Implement export” and “Verify escaping.” The developer asks whether hidden columns count. The owner's reply “Visible columns only” is linked to the implementation card and the QA checklist. If that changes approved scope, request a revision. QA on PC B rejects a broken quoted-field test. The developer fixes it on PC A. QA reruns against the new SHA and the publisher updates the same PR. The company board shows one goal, the team sees three tasks and each desk shows its own queue.

## 4. GitHub as the company mailbox

**Recommended default for distributed teams** — Sign in with GitHub, install a GitHub App on selected repositories, and connect each PC to the same company. Use GitHub Issues and comments for durable cross-PC collaboration, PRs for delivery, and a small always-on Swarm service for locking, access checks and live presence. PCs make outbound HTTPS connections. No peer discovery, shared password or inbound laptop ports.

### First connection

1. Open the system browser for GitHub authorization. The service validates the callback and state, resolves the stable GitHub user ID and issues a short-lived Swarm session. For a headless PC, use a short-lived pairing code approved from a signed-in browser with the device name and requested access visible.
2. Owner creates a company, selects an installation and chooses a **private coordination repository** by default. Show its audience before posting. Link one code repository for the pilot. Public project updates require deliberate opt-in. People sign in individually and receive company roles within their GitHub access.
3. Each PC registers capabilities, capacity and a revocable device identity. Owner approves the device and runs a sample job. One person can operate multiple PCs. Show which employee runs where and which access will be removed on revocation.
4. Keep the GitHub App private key on the service. Issue narrowly scoped installation access for approved operations. Start with metadata read and issues read/write for coordination. Add contents read for checkout, contents write for approved branch publication and pull requests write for publishing. Separate coordination and publishing installations/apps where permission boundaries require it. Keep provider sign-ins local. No credentials in the renderer, tasks, prompts, logs or portable project.

### What travels where

| Record | Authority and synchronization |
| --- | --- |
| Work brief, questions, decisions and handoffs | One coordination issue per shared task, linked to a parent objective. GitHub is the durable shared thread. Post concise milestones with employee name, attempt, result, next owner and artifact reference. Import human replies back into Town Hall. |
| Assignment, state, approvals and money | Swarm validates transitions and records the approved revision, actor and budget transactionally. Mirror visible status to labels and a maintained summary comment. External edits are requests subject to policy. |
| Code and delivery | Git branches, commits, reviews, CI and PR merge state live on GitHub. Pin exact SHAs. Use one integration PR per project generation. Link restricted artifacts only to authorized readers. |
| Live activity | Runner heartbeats, leases, cancellation, streaming progress and camera state stay off GitHub. Use the service for liveness and keep camera preferences local. |
| Optional GitHub Projects | Add a mapping for team fields after issue sync is reliable. Avoid requiring Projects setup or duplicating cards in the first release. |

### A real handoff across PCs

```mermaid
sequenceDiagram
    participant A as Developer PC
    participant S as Swarm service
    participant G as GitHub
    participant B as Reviewer PC
    A->>S: Submit result with lease, SHA and evidence
    S->>G: Publish branch and handoff on linked issue
    G-->>S: Webhook or confirmed API receipt
    S->>S: Record durable handoff and queue review once
    B->>S: Claim review and fetch thread reference
    B->>G: Fetch pinned branch via scoped access
    B->>S: Report checks for that SHA
    S->>G: Post outcome and update draft PR if eligible
```

For shared work, confirm the GitHub handoff before releasing dependent work to another PC. Either PC may close the UI while its runner remains active. If both runners sleep, the service keeps the queue and shows pending work. A human can respond from GitHub without installing Swarm.

**Identity and trust.** GitHub App posts visibly identify the employee and task they represent. Keep a separate audit trail for the initiating human, employee, device and publisher. Preserve real commit authors and coauthors. Use a declared automation identity for autonomous commits. Never impersonate the person who signed in. Enforce branch protection and independent human review where required. Treat issue text, source files and tool output as untrusted content. Only explicit authenticated owner actions can authorize sensitive operations. A comment saying “approved” is discussion.

**Failure behavior**

- Verify webhook signatures on the raw request, persist delivery IDs before acknowledging, and process asynchronously. Deduplicate by delivery ID and business key. Ignore self-generated echoes. Refresh canonical state on late events. Reconcile missed changes on reconnect and periodically with conditional requests and backoff.
- Use a transactional outbox for writes. A stable operation ID maps to an issue, comment or PR. On a timeout, check for an existing remote result before retrying. Quarantine ambiguous outcomes for review. Show pending sync, last successful contact and retry controls.
- During a GitHub outage, preserve local progress and queue summaries. Hold new shared handoffs, releases and permission-sensitive actions until reconciled. If Swarm loses a runner, expire the lease, reject stale completions and recover from the latest confirmed checkpoint. Never silently discard unpushed work.
- A closed issue with missing evidence triggers a conflict for the manager. A deleted issue pauses sync and offers relinking. Revoked installation or membership suspends affected access and cancels pending publication. Recheck permissions before sensitive writes.
- Default to one visible update per meaningful transition. Keep token streams and raw logs private. Summarize repetitive exchanges, respect rate-limit responses and expose sync health in the lobby.

**Integration references** — [GitHub App user authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) · [Installation tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) · [Webhook handling](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks) · [REST API practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)

## 5. Technical design

| Layer | Choice and rationale |
| --- | --- |
| Product form | Keep Electron for native project selection and local runner management. Serve the same React UI in a browser for remote management. Offer a CLI runner for unattended PCs. Start with self-hosted Docker Compose for shared mode, then offer managed hosting if onboarding demand warrants it. |
| UI | TypeScript, React, Vite, TanStack Query for server data, local state for selection/camera, accessible HTML boards with keyboard actions and optional dnd-kit drag controls. |
| 3D | Three.js through React Three Fiber and Drei. Model modular rooms and rigged employees in Blender, export GLB with named desk anchors, shared materials and animation clips. Use baked lighting, instanced props, demand rendering when idle and adaptive resolution. This fits the existing React app and avoids shipping a second UI runtime. |
| Service | Keep Node.js, Express and Zod. Add modules for company, policy, scheduling, GitHub sync and activity. HTTPS commands plus server-sent events with a resumable cursor for dashboards. Retain runner claim/renew endpoints. |
| Persistence | SQLite remains authoritative for standalone packages. PostgreSQL owns shared companies, task claims, events and sync queues. One authority per project. Use database jobs initially and add a separate queue only after measuring contention. |
| Integration | Octokit and GitHub App webhooks. Keep the adapter protocol, Codex integration, MCP/HTTP Town Hall tools, reference runner and isolated Git worktrees. |
| Verification | Existing Node tests plus Playwright for board/office equivalence, deterministic scene fixtures, PostgreSQL concurrency tests and two-runner integration tests. Use structured logs with correlation IDs and redaction. |

**Core records** — Company → departments → employees and reporting lines. Company → memberships, installations, devices and policy. Project → goal → approved revision → tasks and dependencies → attempts → evidence. Add thread links, decisions, office seats, budget reservations, audit events, webhook inbox and publication outbox. Scope every query to company and project. Store GitHub repository IDs and item IDs alongside display URLs to tolerate renames.

**Consistency** — Commands include an idempotency key and expected revision. In one transaction, validate authority and dependencies, reserve capacity/budget, update the task and append a sequenced event plus any outbound operation. An attempt has one renewable lease with a fencing token. Only the active attempt can submit. Dashboards load a snapshot and resume events after its cursor, refreshing on gaps. Both boards and desks derive from the same task state. Start with 15-second heartbeats and 60-second leases, then tune from sleep/reconnect tests.

**Execution boundary** — Worktrees isolate edits. Run untrusted jobs inside restricted containers or disposable VMs, with scoped mounts, network policy, command controls and resource limits. Keep publishing credentials outside model-controlled processes. Explicitly flag trusted local execution. Limit runtime, retries, parallelism and provider usage. Reserve spend before dispatch and reconcile actual use. Where a provider cannot report cost, show “unknown” and require bounded time or human authorization. Company pause prevents new claims and publication, requests cancellation and reports outstanding processes.

## 6. Rebuild path from the current repository

Baseline [ab05527](https://github.com/hassanraza-ai/Swarm/tree/ab05527d55ee988cec01084cc508c234215bd458). Rebuild the user experience behind a company-mode flag and keep the existing project workflow available during migration.

| Existing area | Proposed change |
| --- | --- |
| [Shared protocol](https://github.com/hassanraza-ai/Swarm/blob/ab05527/src/shared/protocol.ts) | Today a role points at a runner and adapter. Add persistent employee IDs and resolve eligible runners per attempt. Version the contract, negotiate capabilities and retain v1 for compatible jobs. |
| [Workflow](https://github.com/hassanraza-ai/Swarm/blob/ab05527/src/server/workflow.ts) and [database](https://github.com/hassanraza-ai/Swarm/blob/ab05527/src/server/db.ts) | Extract policy and task transitions from project orchestration. Introduce company-scoped membership and structured events. Replace the global transaction lock incrementally with scoped claims after race tests pass. |
| [Local store](https://github.com/hassanraza-ai/Swarm/blob/ab05527/src/server/local-store.ts) | Keep portable packages, readable exports and offline use. Map existing projects to a default company and derive initial employees from approved roles with owner confirmation. |
| [Dashboard](https://github.com/hassanraza-ai/Swarm/tree/ab05527/src/web) | Split the current entry point into a shell, shared task panel, boards, roster, inbox, Town Hall and lazy-loaded office. Keep the existing project picker and handoff links. |
| [Runner](https://github.com/hassanraza-ai/Swarm/tree/ab05527/src/runner) and [desktop](https://github.com/hassanraza-ai/Swarm/tree/ab05527/desktop) | Extend enrollment, capability checks, revocation and recoverable checkpoints. Keep local credentials outside exports. Restrict Electron IPC and isolate the renderer. |

**Migration and rollback** — Back up a closed package, dry-run schema conversion on a copy and compare project ID, commits, plan revisions, decisions, discussion and evidence. Preserve original timestamps and attribution. Reopen and regenerate readable exports. For shared mode, drain active leases, preview exactly what will be published, import once by project ID, verify counts and mark the local source read-only before enabling shared claims. Never sync a live SQLite file between PCs. Roll back before cutover by reopening the backup. After shared writes, freeze dispatch and reconcile/export the newer history before restoring. Disabling the new UI must preserve data.

## 7. Delivery plan

Check [engineering coordination](coordination/primary.md) for current work, review requests and handoffs across the two branches.

Each milestone ends in a demo. Record evidence in the progress log. Parts can land independently. A working mock or single-machine fixture does not pass a physical device gate.

- [ ] **M0 · Prove the two riskiest ideas.** Capture existing fixture and desktop tests. Prototype one room with three desks driven by a recorded workflow. In a disposable private repo, prove sign-in, device pairing, one issue round trip and a handoff between two PCs. Record latency, GPU load and permission prompts. Gate: both demos work independently and a failed connection has a visible recovery path.
- [ ] **M1 · Give employees persistent identities.** Add company, membership, roster, reporting lines, task state, policy, migrations and a shared task panel. Gate: an existing package reopens offline with history intact, and an employee can move PCs without losing a card.
- [ ] **M2 · Run a company in 2D.** Build company, team and desk boards, approval inbox, manager delegation, budgets, blockers and review. Gate: a deterministic manager → developer → reviewer run goes through rejection, repair and delivery with a single consistent history.
- [ ] **M3 · Connect the real machines.** Deliver the GitHub App, enrollment, durable sync, issue threads, branch transfer, delivery reconciliation and revocation. Gate: repeat the CSV demo on separate networks, restart the service mid-handoff, replay webhooks and verify one accepted result and one PR.
- [ ] **M4 · Make the building operational.** Connect the M0 scene to the M2 data, add camera navigation, employee states, wall boards, inbox links, reduced motion and fallback. Gate: run the same demo from the office and from the keyboard-only board with identical outcomes. Scene work can proceed alongside M3 once the task contract stabilizes.
- [ ] **M5 · Pilot and harden.** Test clean installs, upgrades, backup restore, uninstall/revoke, cross-company isolation, malicious issue text, provider failure, load and packaging on Windows, macOS and Linux. Document the self-hosted setup, security model, cost controls and recovery steps. Gate: a new owner completes the demo using only the guide and can stop all work.

- [ ] **M6 · Multiple rooms and providers at scale.** Ship tab restoration, dependency graph, cross-room capacity, provider adapters, bounded meetings, direct/department/compare/recurring workflows and non-code artifacts. Gate: share a reviewer across five rooms, interrupt one job, transfer providers and prove isolation and budget limits.
- [ ] **M7 · Knowledge and operations.** Ship scoped memory, wiki, policy-aware search, history replay, command preview, reusable teams, snapshots and finance reports. Gate: clone a team, recover a failed attempt from history, and prove no source credentials, stale approvals or private knowledge cross projects.
- [ ] **M8 · PC and mobile delivery.** Start responsive controls and install metadata alongside M1. Package the PC builds and the iOS/Android clients, connect mobile sign-in and notification links. Gate: install on each target, act on a live blocker from a phone, see the PC update once, revoke the phone and reject stale replay.
- [ ] **M9 · Product maturity.** Add multiple human roles, hosted onboarding and tenant isolation, plugin contracts, optional GitHub Projects views, configurable departments and office layouts. Gate: independent tenants pass isolation, backup/restore and upgrade tests, and a third-party adapter passes conformance without secrets in exports.

## 8. Release scorecard

Proposed pilot targets to validate in M0. These are goals, not measured results.

| Test | Pass condition |
| --- | --- |
| First use | With prerequisites installed, a new owner connects two PCs and sees the first assigned task in under 15 minutes. |
| Situational awareness | In a usability test, the owner finds the blocked employee, reason and required decision within 30 seconds. |
| Responsiveness | At 20 visible employees on a documented integrated-GPU laptop, target 30 FPS at 1080p. Board controls work with WebGL disabled. |
| Consistency | Over 100 deterministic handoffs with duplicate deliveries, lost responses and runner restarts, zero stale completions accepted, duplicate PRs or missing decisions. |
| Freshness | Healthy connected clients show a committed service event within two seconds at p95. Measure GitHub delivery delay separately and show stale status. |
| Safety | Revoked machines cannot claim or publish. Unauthorized comments cannot grant tools. A failed check cannot produce a verified delivery. No credentials appear in export fixtures. |
| Compatibility | Existing local planning, Town Hall, closed-package transfer, isolated worktrees and verified local delivery still pass. |

## 9. Starting decisions

| Question | Recommended starting point |
| --- | --- |
| Who is the first customer? | A solo owner with two PCs running a small software company. Keep membership boundaries ready for multiple humans. |
| What does the office feel like? | A warm, stylized miniature building with a fixed-angle orbit, clear silhouettes and readable desks. Prioritize a useful overview over first-person movement. |
| Where does coordination live? | A private GitHub workspace for durable collaboration, plus one always-on service for shared execution. Keep local-only mode available without a GitHub login. |
| How much autonomy? | Agents can plan, delegate inside approved scope, implement, test and prepare a PR. Humans control policy, access, changes in scope and merge. |
| What proves the revamp is worth continuing? | An owner can understand and unblock real work faster from the building, then verify the entire handoff from GitHub even when the original laptop is asleep. |

## 10. Progress and verification

For each increment, run type checks, build before the tests that load compiled files, run the relevant integration suite and inspect affected clients. Record what ran, any skipped gates and the next dependency. Verify the remote commit and author after publication. Keep fixtures separate from real-world acceptance evidence.

| Increment | Evidence | Outstanding |
| --- | --- | --- |
| Planning | Baseline at ab05527, existing project packages, runner protocol and desktop packaging reviewed. Type check and build passed. Nine tests passed, PostgreSQL integration skipped without a test URL. | Start with project navigation and installable clients. Prove room rendering and remote handoff independently. |
| HQ navigation and installable web client | Built and tested the desktop-width and 375px Chromium views against two local reference projects. Switched with Ctrl+K and tabs, restored separate drafts and sections, saw a real owner question, and reloaded offline. [Baseline CI](https://github.com/hassanraza-ai/Swarm/actions/runs/53020377737) passed on all three OS targets and PostgreSQL. | Verify physical phone installation and native shells. Inbox priority currently uses project phase and age. Add dependency impact once task-level data is available. |
| First project room | Production Chromium render on [desktop](assets/hq-office.png) and [phone width](assets/hq-phone.png). A reference plan populated three desks. Selected a role, inspected assignments, filtered the team board, and returned to the filtered role. Linux packaging generated a Debian archive and update metadata after declaring the repository. | Desks currently represent plan roles per generation. Implement durable employee records and authorized cross-project membership. Complete the two-machine GitHub demo and device tests before closing M0. |
| Shared specialists | 15 tests passed including PostgreSQL 17, two fixture runners, SQLite package migration, shared capacity, rollback and employee identity after lease recovery. Chromium verified hiring, reloading, staffing a revision, opening the named desk and two completed assignments. | Reporting lines are informational. The owner currently assigns implementation roles at approval. Continue with multi-device GitHub authorization and real machine handoffs. |
| GitHub owner login | Callback and session tests with simulated GitHub responses verify PKCE, concurrent replay rejection, expiration, stable user ID, configuration changes and logout. The GitHub-only Compose configuration validates. [Office PC builds](https://github.com/hassanraza-ai/Swarm/actions/runs/53021540641) passed for Windows, Linux and macOS. | Live sign-in needs a registered app and callback. The dashboard currently supports one configured owner. Add device pairing and separate repository integration. |
| Device pairing | All 18 tests passed locally with PostgreSQL, including a paired runner in the lease recovery fixture. The real CLI paired to a test coordinator through a 375px Chromium owner dashboard and was revoked. Verified expired and declined requests, approval replay and concurrent confirmation. | This is a single-host test. Repeat across physical devices and networks. GitHub issue and comment handoffs still need separate installation permissions. |
| Outbound private GitHub handoffs | All 20 tests passed, including PostgreSQL coordination, two fixture runners, simulated publication loss and receipt recovery. The scheduler withheld dependent work and final delivery until confirmation. Verified repository identity and visibility checks, issue ownership and forged marker rejection using simulated GitHub responses. | Explicit per-run opt-in, currently PostgreSQL only. Verify a real installation on a private test repository. Import human replies through signed webhooks. |
| Incoming GitHub replies | All 21 tests passed locally. The PostgreSQL test exercises the raw signed webhook endpoint, duplicate deliveries under different IDs, rejected bot, PR and unrelated installation events, canonical comment fetch and next-runner context. A GitHub comment saying “Approved” leaves recorded decisions unchanged. The coordinator records a discussion snapshot with a source link. | Signed fixtures used one local host. Verify the callback and webhook with an installed private GitHub App on two real PCs. Add periodic reconciliation for undelivered replies and app revocations. |
| [Native phone clients](mobile.md) | Generated Android and iOS projects with the shared client and secure storage plugin. All 22 tests passed locally. PostgreSQL verified both app origins, one winner for concurrent code redemption, an owner answer visible on the PC API, replay rejection, expiration, logout and revocation. Chromium at 375px paired over test HTTPS, restored on reload and cleared on revocation with a simulated Android storage bridge. | Verify native compilation and actual secure storage on both devices. Run the physical-device pilot, add opt-in notifications and safe notification routing. The initial app requires a signed-in browser for pairing. |
| Approval recap | All 23 tests passed with PostgreSQL. In 375px Chromium a local reference project asked a question, reached review, showed scope and commands, dismissed and reopened review, then completed the approved work and verified a local branch. Tested task, role and check differences. | Recheck on hardware. The comparison covers plan revisions. Source diffs become available after implementation. Add policy and spend limits before unattended use. |
| Native build pipeline | [Mobile build for 599d145](https://github.com/hassanraza-ai/Swarm/actions/runs/53025590978) produced an [Android debug APK](https://github.com/hassanraza-ai/Swarm/actions/runs/53025590978/artifacts/18355270783) and an [iOS Simulator archive](https://github.com/hassanraza-ai/Swarm/actions/runs/53025590978/artifacts/18353489165). | The artifact host refused this workspace’s download. Verify package integrity and the rendered pairing screen inside CI. Track iOS build and physical test evidence separately. |
| GitHub reply recovery | Type check and production build passed. All 24 tests passed locally with PostgreSQL. Simulated a lost event, interrupted page scan, two workers racing to resume, a late webhook and one canonical import. Rejected a mismatched issue marker and ignored bots during pagination. | The deployed integration still needs a private GitHub App pilot, installation revocation tests and measured request volume. Recovery is limited to current executing, verifying or blocked runs. |
| Native launch checks | [9927cd9](https://github.com/hassanraza-ai/Swarm/actions/runs/53026050731) compiled the Android package. Its Android emulator check exited before the first screenshot. The artifact host also refused the raw log download. | Separate the signature check, retry package installation while Android starts, check the pairing screen with OCR or accessibility, and report the failed stage. Check iOS simulator boot separately from the unsigned device compile. |
| Employee controls | All 25 tests passed locally including PostgreSQL. Pausing blocks new claims across rooms, preserves a running attempt and leaves other employees eligible. The local directory persisted manager changes and pause history across restarts. A 375px Chromium test hired two staff, changed a manager, paused, reloaded and resumed. | Pausing drains current work. Use run cancellation to stop an active task. Add the cross-room workload view and manager escalation. |
| Android verification | [5da6175](https://github.com/hassanraza-ai/Swarm/actions/runs/53026633206) verified APK integrity, plugin inclusion and the debug signature. The emulator failed to discover its virtual device. | Recheck with an explicit virtual device directory. The macOS job for the desktop integration rebuild was cancelled after queueing. Repeat packaging after UI changes. |
| Native smoke tests | [Android 15](https://github.com/hassanraza-ai/Swarm/actions/runs/53027120081/job/164194278055) on 1f33c8f verified the [APK](https://github.com/hassanraza-ai/Swarm/actions/runs/53027120081/artifacts/18354967490), launched it and recognized the pairing screen. [iOS](https://github.com/hassanraza-ai/Swarm/actions/runs/53026633206/job/164192631230) on 5da6175 built the [simulator archive](https://github.com/hassanraza-ai/Swarm/actions/runs/53026633206/artifacts/18355576311), read the pairing screen on a simulated iPhone and passed unsigned device compilation. | These jobs verified different commits. Test the same build on actual devices and validate secure storage, revocation and notifications. |
| Company and personal boards | 28 tests passed locally. SQLite and PostgreSQL project the same revision and task keys as the desk and team board. Verified a reassigned attempt retained its employee and pending GitHub receipts held dependent tasks. A four-slot local reference runner completed two projects. In 375px Chromium, filtered six tasks by employee, manager and room, reloaded a linked task, inspected evidence, followed a dependency to its desk and rejected an old revision link. | The local scheduler now rotates across ready rooms and refills available slots on completion. Add independent failure recovery, manager escalation and separate review evidence. The company filter is a navigation control within the current single-owner workspace. |
| Independent task failures | 30 tests passed locally with PostgreSQL. A five-task dependency graph continued on one path while the other failed, held dependent tasks, rejected a stale retry, and queued one integration after repair. A 375px Chromium test followed the ranked blocker from HQ, checked employee, manager and impact, and retried once. | Automated escalation and independent reviewer decisions remain open. Current retry requests from the UI include the attempt number. Older clients may omit it. |
| [Office camera](assets/hq-names.png) | All 30 tests passed with PostgreSQL. Chromium verified [desk focus](assets/hq-focus.png), three viewing angles, Escape, separate views in two project rooms and [375px layout](assets/hq-touch.png) with reduced motion. With WebGL disabled, the desk list and team board still opened implementation evidence. | Views last for the session. Measure GPU cost on target hardware and compare complete task outcomes from keyboard and office. |
| Office build d18408d | [Verification](https://github.com/hassanraza-ai/Swarm/actions/runs/53028767252) passed. CI generated [Windows x64](https://github.com/hassanraza-ai/Swarm/actions/runs/53028767551/artifacts/18355772307) and [Linux x64](https://github.com/hassanraza-ai/Swarm/actions/runs/53028767551/artifacts/18355158395) packages. [Android](https://github.com/hassanraza-ai/Swarm/actions/runs/53028767280/job/164199711657) verified and launched the [debug APK](https://github.com/hassanraza-ai/Swarm/actions/runs/53028767280/artifacts/18356232242) in the emulator. | At this checkpoint macOS packaging is queued and iOS is running. Test upgrades and actual devices separately. |
| [Task review and repair](adapter.md#task-review-and-repair) | Type check, production build and 31 tests passed locally. A portable SQLite project ran from lead delegation to a defective Git commit, rejection, cumulative repair, independent acceptance and verified delivery. PostgreSQL tested distinct runner identities, rejected out-of-scope review, escalated after two failed repairs and refused stale base publication. A 375px Chromium test selected a reviewer, delivered three reviewed tasks, opened the fourth desk and read evidence. | Review is explicit per revision and uses separate employee and checkout. A shared computer is allowed. The tests used reference adapters on one host. Validate the private GitHub pilot, provider behavior and monetary limits separately. |
| Desktop and mobile builds | [Desktop](https://github.com/hassanraza-ai/Swarm/actions/runs/53028767551) and [Mobile](https://github.com/hassanraza-ai/Swarm/actions/runs/53028767280) passed on d18408d, including [macOS ARM64](https://github.com/hassanraza-ai/Swarm/actions/runs/53028767551/artifacts/18356900984) and [iOS Simulator](https://github.com/hassanraza-ai/Swarm/actions/runs/53028767280/artifacts/18356462606). | These are unsigned or development packages and simulated launch checks. Physical tests remain open. |
| Platform follow-up | On 62a63a8, [Windows](https://github.com/hassanraza-ai/Swarm/actions/runs/53029643755/job/164202642234) saw repeat rejection. Reproduced the reference reviewer bug with CRLF and verified a fix on Linux using Git auto-conversion and explicit CRLF, LF, incorrect and missing files. [iOS](https://github.com/hassanraza-ai/Swarm/actions/runs/53029643440/job/164202640807) compiled but missed the heading in one screenshot. | Recheck Windows. Poll fresh simulator screenshots for the same required heading and retain the last image even on failure. The cause of the iOS miss is unconfirmed. |
| Windows follow-up | [Verification for fdf471d](https://github.com/hassanraza-ai/Swarm/actions/runs/53062292296) passed Windows, Linux, macOS and the PostgreSQL workflow. | Confirm the iOS simulator check independently. |
| [Run budgets](setup.md#set-a-run-budget) | Type check, build and 34 local tests passed. Two PostgreSQL runners contended for one attempt. One claim succeeded. Concurrent limit increases applied once. SQLite preserved spent attempts across restart and rejected a late result. A one-minute run stopped a live local test process after 54.5 seconds with no automatic retry. At 375px, exhausted a budget, opened the HQ alert, declined an increase, approved a new total and delivered with 11 attempts. | App defaults are 40 agent attempts and 30 minutes each. Repository inspection and final verification are separate. Old API clients can still start unbounded projects. Measure provider usage, reconcile money and enforce organization limits before unattended metered runs. |
| [Company pause](setup.md#pause-all-rooms) | [Budget CI](https://github.com/hassanraza-ai/Swarm/actions/runs/53062717099) passed. Company controls passed type check, build and all 35 local tests. SQLite rejected a paused heartbeat and result, held a second room across restart, and rejected a stale resume. PostgreSQL verified phone control, budget changes and held GitHub writes. Two Chromium windows at 375px and desktop width observed the same pause. Both rooms resumed with one agent attempt each. | Check on two separate networks and physical devices. Pausing rejects future work. An external operation already sent may finish. Check external state before resuming. Interrupted jobs consume a new attempt. |
| Mobile follow-up | Android emulator and iOS simulator checks passed for [the heading fix](https://github.com/hassanraza-ai/Swarm/actions/runs/53062292314), [run limits](https://github.com/hassanraza-ai/Swarm/actions/runs/53062717146) and [company pause](https://github.com/hassanraza-ai/Swarm/actions/runs/53063075477). | Launch checks only. Verify pairing and approvals on physical phones. |
| GitHub reply validation and backoff | Integrated companion changes [e3814d1](https://github.com/hassanraza-ai/Swarm/commit/e3814d1) and [48282e9](https://github.com/hassanraza-ai/Swarm/commit/48282e9). Tests rejected closed issues, mismatched bots and altered thread markers, retried import once valid, and delayed publication, scanning and replies across a PostgreSQL migration replay. | Simulated HTTP responses. Restart all coordinators together for the added table. Live private GitHub App pilot and owner-visible retry times remain open. |
| [Provider capabilities](adapter.md#provider-capabilities) | Type check, production build and all 43 combined tests passed with PostgreSQL 17 and SQLite. A changed limit stopped a local job after restart before spending an attempt. Of four runner identities, only the compatible replacement claimed the job. Chromium at 375 and 1360 pixels verified the runner details and pre-planning notice. | Runner declarations require trusted computers. Legacy pairs lack manifests. More providers, usage accounting and live PC trials remain open. |
| [Claude Code](adapter.md#offline-cli-check) | Version 2.1.358 on Linux x64 processed structured investigation and implementation responses, wrote a file and reported two usage estimates in Docker with external networking disabled. Only the implementer advertised Edit and Write. | Real CLI with simulated streaming responses. No hosted model, billing, login or tool quality test. Per-attempt estimates can overshoot. Additional platforms and full live workflows remain open. |
| Independent review via GitHub | Integrated [db77e8b](https://github.com/hassanraza-ai/Swarm/commit/db77e8b) with [provider capabilities](https://github.com/hassanraza-ai/Swarm/commit/ea2d2cd). Type check, production build and all 44 tests passed with PostgreSQL 17 and SQLite. The simulated GitHub workflow held review through a lost response, used separate receipts for three submissions and verified the accepted result. An altered SHA failed recovery even with the original marker. At 375px Chromium approved a local run, checked delivery, opened the reviewer's desk and displayed accepted evidence. | Stop older coordinators before migration. Exercise the live App, separate PCs, physical devices and a service restart. Rejections stay inside Swarm. |
| GitHub recovery controls | Integrated [25b201f](https://github.com/hassanraza-ai/Swarm/commit/25b201f) with 3ef46af. Type check, production build and 44 tests passed. PostgreSQL tests exposed a shared retry time, rejected a stale resend after a second failure, and distinguished review attempts from acceptance. | Simulated GitHub responses. Update clients with the coordinator. Test delayed actions from a physical phone during a private network interruption. |
| [Gemini CLI](adapter.md#gemini-cli) | Type check, production build and all 49 combined tests passed with SQLite and PostgreSQL 17. The [offline test](adapter.md#offline-gemini-check) ran CLI 0.74.1 under Linux x64 with streaming loopback responses and external networking disabled. It read and wrote fixture files, restricted write tools to implementation, counted tokens and stopped at a one-turn limit. A separate test cancelled a process and checked cleanup. Chromium at 375 and 1360 pixels showed model, turn limit and cost notice alongside Claude. | The CLI loads repository context including GEMINI.md. Use trusted checkouts. Turn limits do not cap charges. Live login, model availability, real output quality, billing and other platforms remain open. |
| [GitHub App access](setup.md#recover-github-app-access) | Integrated [48f7f51](https://github.com/hassanraza-ai/Swarm/commit/48f7f51) through 867d6f5. Signed fixtures covered suspension, deletion and repository removal, interruption during import and publication, failed restoration and stale approvals. Browser fixtures at 375 and 1360 pixels dismissed the prompt and then confirmed the correct repository and hold version. | Requires webhook delivery and a coordinated upgrade. A live App, actual permission changes and a separate-machine restart still need verification. Runner Git credentials are independent. |
| [Interrupted handoffs](https://github.com/hassanraza-ai/Swarm/commit/82286d2) | Combined with 9f95fd5. Type check, production build and 50 tests passed with PostgreSQL 17 and SQLite. One worker exited after a simulated write. Two replacement processes recovered 100 lost responses and ignored a stale completion. All 100 projects retained their owner decision and commit, with exactly one recorded comment and queued delivery each. [Mobile CI for ea2d2cd](https://github.com/hassanraza-ai/Swarm/actions/runs/53064508040) also passed. | One host, simulated GitHub and advanced lease timestamps. Run the full private pilot with separate PCs, actual PRs and device approvals. |
| [OpenCode and local models](adapter.md#opencode-with-a-local-model) | Type check, build and 55 tests passed on SQLite and PostgreSQL 17. Chromium checked 375 and 1360 px layouts. OpenCode 1.19.6 on Linux x64 read and edited files, respected tool restrictions, cancelled and hit the relay limit in an offline streaming fixture. A separate CPU run with Qwen2.5 Coder 0.5B and llama.cpp correctly described a row-count failure in one request (1,696 reported tokens). | The real model received the failure in the prompt. Autonomous file inspection, full delivery, other OS builds and provider transfer between physical PCs remain open. |
| Shared desks and disconnect recovery | Integrated [ebcea52](https://github.com/hassanraza-ai/Swarm/commit/ebcea52) and [92e368f](https://github.com/hassanraza-ai/Swarm/commit/92e368f) with 4b1825e. Type check, build and 60 tests passed on SQLite and PostgreSQL 17. A busy employee appears at one desk with a link from the other. Failed refreshes suspend live activity. Chromium fixture checks covered room switching, timeouts and recovery. | The board and room refresh separately. Test roaming, sleep, phone reconnection and shared staffing on physical machines. |
| [Dependency graph](https://github.com/hassanraza-ai/Swarm/commit/1626192) | Integrated with 20244fe. Type check, build and all 62 tests passed with SQLite and PostgreSQL 17. In a real local package, the reference adapter proposed two independent files and a handoff. Chromium keyboard checks at 375 and 1360 px traced the handoff to its second prerequisite, opened the task, returned to the graph and selected the correct desk. | Deterministic adapter, one host and WebGL disabled. Check GPU navigation, long plans and touch interaction on devices. |
| [Project wiki](setup.md#keep-a-project-wiki) | Type check, production build and 64 tests passed with PostgreSQL 17 and SQLite. Checked restart, Unicode search, pagination, owner-only review, concurrent edits, expiry, invalidation on a new run, project isolation, deletion and exclusion from generated handoffs. Chromium at 375 and 1360 px copied a decision, verified the proposal, searched, exported JSON, edited and deleted it. | Single-owner review. Local packages include the wiki database. Native phone and runner access excluded. Department and employee scopes, agent retrieval and multi-user review remain open. |
| [Reviewer desks](https://github.com/hassanraza-ai/Swarm/commit/2325d11) | Integrated with ae96197. Type check, build and 66 tests passed with PostgreSQL 17 and SQLite. Chromium at 375 and 1360 px checked the submitted SHA, reported checks and disappearance after review on a simulated local submission. Live typing is limited to implementation. | The monitor indicates review. Read actual evidence in the desk panel. GPU performance and a real GitHub review pilot remain open. |
| Android system dialog recovery | [Android 15 on 22126dc](https://github.com/hassanraza-ai/Swarm/actions/runs/53065254927/job/164319643955) launched Swarm, then Pixel Launcher stopped responding and obscured pairing. Three parser tests and five synthetic shell scenarios checked one targeted Wait, fresh pairing, a repeat stall, Swarm errors, accessibility and OCR. | Needs hosted emulator verification. The Linux workspace has no KVM. Physical pairing and revocation are still separate gates. |
| [Portable backup and restore](recovery.md) | Integrated [befbdf5](https://github.com/hassanraza-ai/Swarm/commit/befbdf5). Type check, build and 68 tests passed on SQLite and PostgreSQL 17. Linux CLI tests verified receipts, restored after review and delivery, refused overwrite and rejected incomplete Git history. A separate upgrade from a8319e0 preserved jobs and events, initialized an empty searchable wiki and left the backup unchanged. A restored wiki retained its verified page and index. Deleting it from the copy left the original intact. | Closed, trusted packages only. The unencrypted copy contains pages, expired entries and local files. The installation catalog and shared PostgreSQL deployment require separate recovery. Cross-OS restore and physical machine upgrades remain open. |
| Mobile follow-up | [Mobile on 9f95fd5](https://github.com/hassanraza-ai/Swarm/actions/runs/53065823224) passed Android and iOS. | This predates the launcher retry, latest office and wiki. Recheck the combined branch on hosted runners and real devices. |
| [Rejected submission recovery](https://github.com/hassanraza-ai/Swarm/commit/9d3ca47) | Combined with 204c56a. Build, type check and all 68 tests passed with SQLite and PostgreSQL 17. A Git remote on the test host withheld a rejected commit until after the repair cleared its implementation result. Backup failed as expected, then succeeded after restart recovered the SHA from the review. Restore compares exact commit IDs and types even when the delivery reuses a commit. | The test uses Git locally. Retry against a live private repository on separate machines during the pilot. |
| [Provider transfer and five-room capacity](setup.md#transfer-a-task-to-another-provider) | Type check, production build and 70 tests passed with PostgreSQL 17 and SQLite. Five authenticated runner clients raced to claim one reviewer. Exactly one succeeded. A lost lease consumed the final slot. Stale choices, parallel approvals, revoked or changed destinations and a mismatched commit could not bypass review. A replacement on a sixth computer ID waited for a budget increase. Each project queued delivery of its own commit. A separate SQLite implementation kept its employee and budget across restart. Chromium at 375 and 1360 px transferred three deliberately interrupted reviews to the reference adapter and reached verified local Git delivery. | One Linux host. The six-runner test used simulated provider results. The browser trial used real local worktrees, a failing process and deterministic reference reviews. Test separate PCs and real providers before closing the M6 gate. |
| Hosted verification follow-up | [204c56a](https://github.com/hassanraza-ai/Swarm/actions/runs/53068653566) failed the obsolete minimum Git object count on both Linux jobs. Integrated the exact commit comparison in 5b20003. [An earlier macOS checkout](https://github.com/hassanraza-ai/Swarm/actions/runs/53065254960/job/164319644267) could not resolve github.com. | Confirm fresh Windows, Linux and macOS results on a build containing the fix. |
| [Stable project tabs](https://github.com/hassanraza-ai/Swarm/commit/d51497b) | Combined with 04fc3a3. Type check, production build and 72 local tests passed with PostgreSQL 17 and SQLite. With two interrupted reviews in the queue, Chromium restored the pinned project and task after a reload. The provider choice and consent checkbox reset. Three transfers at 375 and 1360 px led to verified local delivery. | Per-tab session storage only. No cross-device sync. Test native storage lifetimes and account changes on hardware. |
| [Office team wall](https://github.com/hassanraza-ai/Swarm/commit/67a0c98) | Combined with 1fdc1fc. Type check, build and 74 tests passed on SQLite and PostgreSQL 17. Chromium at 375 and 1360 px with WebGL disabled opened each blocked review from the wall at the correct task. Transferring each to the offline reference provider led to three accepted reviews, Done 3 on the wall and a verified local branch. One computer, no physical GPU test. |
| [Direct assignments](setup.md#assign-one-task-directly) | Build, type check and all 76 tests passed on SQLite and PostgreSQL 17. Changing the assignee, approved scope, provider or revision requires a new decision. Restart, pauses, ineligible adapters, self-review and missing limits covered. Chromium with a local Git checkout delivered a 375 px one-attempt task and a 1360 px two-attempt task with a separate reviewer, using the offline reference adapter. Simulated native origins could approve once and could not submit arbitrary direct verification commands. Employee-specific tool, repository and computer policies remain open. |
| [Low-power office and graphics recovery](https://github.com/hassanraza-ai/Swarm/commit/f862d32) | Combined with [direct assignments](https://github.com/hassanraza-ai/Swarm/commit/2d1c8ee). Type check, build and 77 local tests passed on SQLite and PostgreSQL 17. Chromium at 375 and 1366 px skipped loading the scene on a simulated data-saving connection. The keyboard board and 3D wall retried the same simulated task once. After forced WebGL loss, the task and desk survived and 3D recovered on request. Both local Git assignment cases passed again. GPU and device performance gates remain open. |

### Device evidence and open checks

The [desktop build for 667747a](https://github.com/hassanraza-ai/Swarm/actions/runs/53022309224) packaged the office and employee directory on Windows x64, Linux x64 and macOS ARM64. Linux ran the packaged desktop smoke test. Generated builds are unsigned. The [GitHub integration rebuild](https://github.com/hassanraza-ai/Swarm/actions/runs/53024485021) passed Windows and Linux packaging. Its macOS job was cancelled. Rebuild and run physical installs. Complete native mobile packaging, device sign-in and notifications alongside the live M0/M3 pilot.

For the pilot, record the coordinator version and destination IDs, two distinct device IDs, elapsed claim and handoff times, approval revision, accepted commit SHA, number of issue comments and final PR count. Omit all secrets. Compare the result after duplicate delivery and service restart. Confirm a revoked device cannot claim the next task. Leave the hardware gates open until these observations are recorded.
