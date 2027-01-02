# Set up Swarm

## Swarm desktop

The desktop window uses the same workspace and built-in runner as the browser dashboard. Choose **File → Open .swarm Project** to open an existing package from a native picker. On macOS the app registers `.swarm` project folders for Finder. On Linux and Windows, you can also open a project by passing the folder path to the launcher. **File → Open in Browser** opens the same workspace in your default browser.

Desktop builds are available as workflow artifacts for Ubuntu and Debian (`.deb`), Windows (installer), and macOS (app ZIP). These development builds are unsigned. The app includes its own runtime. Install Git and sign in to the Codex CLI separately for live agent work. [Desktop builds](https://github.com/hassanraza-ai/Swarm/actions/workflows/desktop.yml)

The [Desktop workflow](../.github/workflows/desktop.yml) checks the Debian and Windows installers on disposable machines and opens the Mac app from its ZIP. It launches twice with a temporary workspace and an offline adapter. Each launch must open the expected project, render Town Hall and handoff tools, keep existing history and stop its local service on quit. The installer checks also remove the installed app. These checks leave signing prompts, system upgrades, file associations and real user data recovery for a separate device pilot.

To run the desktop launcher from source after building the app:

```sh
npm --prefix desktop ci
npm --prefix desktop start
```

The desktop downloads are separate from the ordinary browser build. The launcher reuses the local service on port 8080 when it is already running. Otherwise, it starts the service and stops it on exit. Set `SWARM_DESKTOP_PORT` if that port is occupied by another app.

On Windows and Linux closing the window quits Swarm. On macOS closing the window keeps the runner available. Choose **Quit Swarm** to stop it. Before stopping its own service, the desktop checks for active leases, queued jobs and GitHub writes. If any exist, or the check fails, **Keep Swarm open** is the default. This includes password-protected workspaces when the launcher cannot read the queue. A service you started separately continues running.

The check is a snapshot. New work can arrive while you decide. Let active jobs finish first if possible. Quitting can interrupt an attempt and consume part of the run budget. Reopen Swarm to continue queued work and check Activity for interrupted attempts. A forced shutdown can bypass the warning.

## Start the local app

Install Node.js 22.13 or later and Git. Sign in to the Codex CLI on the computer that will run the built-in Codex adapter.

```sh
npm ci
npm run build
npm start
```

Open [Swarm on this computer](http://127.0.0.1:8080). The app starts a built-in runner with one job slot and saves packages under `~/Swarm/projects`. Set `SWARM_HOME` to use a different location. Local mode uses SQLite bundled with Node.js.

Set `SWARM_LOCAL_SLOTS=2` before starting the local app to let two independent assignments work and talk in Town Hall at the same time. To use multiple agent tools on that computer, set `SWARM_LOCAL_ADAPTERS_FILE` to the absolute path of a JSON file containing an adapter array. The array uses the same entries as the enrolled runner configuration and can mix built-ins and custom executables. [Adapter configuration](adapter.md#configure-an-adapter)

Choose **New project** to start with an empty local repository, import the committed branch of an existing Git checkout, or clone a GitHub repository. Local Git projects use the built-in runner. Approve the reviewed plan to begin work. When the local integration branch passes its checks, choose **Apply to local branch** to fast-forward the package checkout to the verified commit.

Copy a package while its app is stopped to bring it to another installation. Choose **Open .swarm project** and enter the package folder's absolute path. Use `START_HERE.md` for agent handoffs and `history.jsonl` for the complete activity log. See the [local-first development plan](local-first.md) for the format and lifecycle.

To use [Claude Code](adapter.md#claude-code), configure an explicit per-attempt USD estimate in the adapter file. For [Gemini CLI](adapter.md#gemini-cli), set the model and turn limit there and provide the API key through the runner environment. For [OpenCode](adapter.md#opencode-with-a-local-model), configure a local model server, port and per-attempt request limit. Review the computer's advertised tools and limits under **Runners**. All eligible computers may receive source and discussion during planning. Pair updated remote runners again before using new capabilities.

For a local demonstration, start with `SWARM_LOCAL_ADAPTER=reference npm start` in a POSIX shell, or set `SWARM_LOCAL_ADAPTER` to `reference` in your shell before starting. The reference adapter uses deterministic fixture tasks and works without an agent-provider account.

## Connect remote runners to a local installation

Point an HTTPS reverse proxy at the local app on `127.0.0.1:8080`. Start Swarm with `SWARM_ORIGIN` set to the proxy's public HTTPS origin and `SWARM_OWNER_PASSWORD` set to a strong password of at least 16 characters. Enroll the remote computers using that same HTTPS origin. Choose a GitHub source and select the eligible runners when creating a project.

## Self-host Swarm with PostgreSQL

The PostgreSQL deployment serves projects from a central database. Existing installations can continue using it.

1. Point a DNS name at a server you control. Install Docker with Compose and allow inbound ports 80 and 443 for Caddy.
2. Clone this repository on the server. Copy `.env.example` to `.env` and set `SWARM_DOMAIN`, a random `POSTGRES_PASSWORD`, and either an owner password of at least 16 characters or [GitHub sign-in](#sign-in-with-github).
3. Run `docker compose up -d --build`, then open `https://<your-domain>` and sign in. Caddy terminates HTTPS. PostgreSQL and the app use the private Compose network.
4. Back up the PostgreSQL database and the deployment configuration. Projects, decisions, job history, and approvals live in PostgreSQL. Git commits and pull requests live in GitHub. Follow the [offline backup and recovery guide](coordinator-recovery.md) before restoring a copy.

An initial build downloads the container images and locked npm dependencies. Later builds can reuse the image layers and npm install layer unless the lockfile changes.

### Open your first shared room

The owner’s browser shows a setup guide at **HQ** until the first project exists. Use **Pause company → Pause all rooms** to rehearse without starting new assignments. Check for active work and external requests before relying on the pause.

1. Choose **Set up a computer**. Use the displayed server address on a trusted computer and follow [the pairing steps](#pair-from-a-second-pc). For a rehearsal, use the reference adapter by appending `--reference` to the init command. This adapter exercises the workflow with sample responses.
2. Return to HQ after starting the runner. The guide checks for recent contact, timed work, publishing and the adapter capabilities needed for each workflow. It cannot check repository permissions, provider balances or CLI sign-in. A single lead adapter must support delegation, drafting and revision. Other stages can run on other eligible computers.
3. Choose **Open People → Build a team**. Hire a solo assistant or review a larger roster. A direct assignment requires an active employee. Managed projects allow staffing at approval.
4. Choose **Create a project** and review the selected computers. New shared browser projects preselect online computers with time limits and exclude paused or revoked ones. Review GitHub access and set a small budget before planning. Planning can invoke a provider before plan approval.
5. If rehearsing, confirm one queued job and no active lease under **Company paused**. Cancel the test project before resuming if you want to avoid execution. Review the affected rooms before any resume.

The [browser check](../scripts/onboarding-smoke.py) needs a built checkout, Python Playwright, Chromium and a disposable PostgreSQL database set via `SWARM_TEST_DATABASE_URL`. It pairs a loopback CLI, hires a starter employee and checks the project stays queued at two screen widths.

## Sign in with GitHub

A self-hosted workspace can use a GitHub App to authenticate its owner and optional report viewers. Use a separate GitHub App for development, grant it no repository write permissions, and configure the callback to match the externally visible origin exactly. See [GitHub's web application flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app).

1. For a deployment at `https://office.example`, register `https://office.example/api/v1/auth/github/callback` as the callback. Configure `SWARM_ORIGIN` with the origin only. Compose derives it from `SWARM_DOMAIN`.
2. Verify the owner's account using `gh api user --jq '[.login, .id]'`. Set `SWARM_GITHUB_OWNER_ID` to that **numeric account ID**. Set `SWARM_GITHUB_CLIENT_ID` and `SWARM_GITHUB_CLIENT_SECRET` on the coordinator only. Keep secrets out of source control, screenshots, runner configs and project packages.
3. Restart the service. On a second computer or phone open the HTTPS workspace in the system browser and choose **Sign in with GitHub**. Verify the account shown in the sidebar and test sign-out. The configured owner account and the owner password both grant full access. After verifying recovery access, leave `SWARM_OWNER_PASSWORD` blank for GitHub-only login.
4. For an account change, update the configured numeric ID and restart. Swarm checks the active ID on every authenticated request. To permanently invalidate all browser sessions, clear both the `sessions` and `report_sessions` tables during maintenance. Do this too if a secret is compromised.

The coordinator binds a one-time, ten-minute state to the initiating browser with PKCE. It uses the GitHub token to fetch identity and discards it. A separate Swarm session lasts up to twelve hours. Removing GitHub authorization alone does not immediately end that session. Repository access, issue synchronization and runner credentials are separate from owner login. Keep the local-only desktop experience on loopback. Open the shared HTTPS dashboard in the system browser for this sign-in flow.

### Give someone read-only report access

Leave `SWARM_GITHUB_REPORT_VIEWER_IDS` empty for an owner-only workspace. To share the [daily digest](#read-the-daily-digest), verify the intended readers’ numeric GitHub account IDs. Enter them as a comma-separated list on the coordinator and restart all instances with the same configuration. Exclude the owner. The service rejects duplicate entries, invalid IDs and partial GitHub settings.

Readers sign in with GitHub from their browser. They can see all room names and identifiers, current phases, decisions required, delivery totals, blocked time and reported usage. Only grant access if those details are appropriate for every reader. The report has no project links for this role. The server denies access to project details, assignments, discussion, the directory, wikis, devices and owner actions. Never share the owner password or pair the reader’s phone as an owner device.

To revoke access, remove the ID and restart every instance. Startup deletes viewer sessions for removed IDs. An old viewer session cannot become an owner session. Recheck the browser after revocation. Already viewed information cannot be recalled. When restoring an older database, invalidate restored sessions before reopening access.

## Private GitHub task handoffs

This opt-in integration runs on the PostgreSQL coordinator. Existing projects and local packages continue to work without it. Use a dedicated **private** repository with Issues enabled, visible only to the intended team.

1. Create a separate GitHub App for coordination. Grant read/write access to Issues and read access to metadata. Install it only on the coordination repository. Keep the app private key on the coordinator. [GitHub installation access](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)
2. Configure the following together. Set the app ID and installation ID from GitHub. Determine the repository ID with `gh api repos/OWNER/REPO --jq .id` and the numeric bot ID with `gh api 'users/APP-SLUG[bot]' --jq .id`. Store the PEM value as a secret, with real newlines or literal `\n` separators. Never add it to version control.

   | Setting | Value |
   | --- | --- |
   | SWARM_ISSUES_APP_ID | Numeric GitHub App ID |
   | SWARM_ISSUES_INSTALLATION_ID | Numeric installation on the coordination account |
   | SWARM_ISSUES_REPOSITORY | OWNER/REPO |
   | SWARM_ISSUES_REPOSITORY_ID | Stable numeric repository ID |
   | SWARM_ISSUES_BOT_ID | Numeric user ID of the app bot |
   | SWARM_ISSUES_PRIVATE_KEY | App signing key in PEM format |

3. Restart Swarm. For an approved pilot, review the project name, task titles, roles, employee names and dependencies before sharing. Under **Plan**, check the destination and opt into task handoffs before approving the revision. Each run requires a separate opt-in. Swarm creates one objective issue and one issue per task. Result comments include the employee or role, attempt, task ID, commit SHA and next roles. GitHub access to the source repository still comes from the runner.
4. Follow **GitHub handoffs** inside the project. Initial tasks run while the coordinator creates issues. When independent review is enabled, each new submission or repair posts the implementer, task, attempt, commit SHA and reviewer to the task issue. The reviewer waits for confirmation of that specific comment. Acceptance posts a separate result. Dependent work and final delivery wait for confirmed result comments. If the coordinator cannot confirm a write, it checks for the app's receipt marker before requesting help. A connection loss does not authorize a second POST.
5. If a row shows **Needs verification**, verify the app configuration, private repository, bot ID and issue status. Restore the original destination if configuration changed. Use **Check for receipt** to rescan up to 1,000 entries. Only choose **Resend missing item** after checking GitHub directly for an absent issue or comment. Retrying a successful write can create duplicates. Each recovery action applies to the displayed operation once. Refresh older clients before recovery. Do not remove the hidden operation markers. Cancelling a run stops new publications but cannot recall a request already in flight.

**Upgrading a shared coordinator.** Stop older coordinator processes before starting the new version. Startup adds the shared retry and access event tables, a review attempt column and recovery IDs for pending decisions. Older processes cannot distinguish submission receipts from final results. Already queued reviews keep their original dispatch behavior. While a write awaits confirmation, leave the issue or comment body intact. Recovery checks the full text and marker, allowing Windows and Unix line endings. An altered receipt requires investigation before any manual resend.

When GitHub [rate limits the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit), coordinators sharing PostgreSQL pause new issue publications, reply imports and recovery scans for that repository. Signed webhooks can still queue replies. Swarm waits at least a minute and honors longer retry and quota reset times. Repeated limits increase the minimum delay up to an hour. The GitHub handoffs panel shows the earliest retry time in your local time zone. Restarting the coordinator preserves the wait. Requests already in progress may finish. If a write was attempted, Swarm checks for its receipt after the wait. Avoid manual resends while recovery is pending.

### Compare a GitHub Projects view

Open a room with at least one linked GitHub issue in an owner browser. This optional comparison uses a file on your computer and requires no extra app permissions.

1. On GitHub, open the project view and choose **View → Export view data**. See [GitHub’s export instructions](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-your-project/exporting-your-projects-data). Keep the downloaded TSV private. It may include other teams.
2. Under **GitHub handoffs**, expand **Compare with GitHub Projects**. Choose the UTF-8 TSV file. Include a column named **URL**, **Issue URL**, **Item URL** or **Title URL** with the complete issue addresses. The reader uses the first of those column names present, in that order. It matches the repository and issue number against this room’s linked issues. PRs, draft items and other rooms are excluded.
3. Map the status and team selectors to your own columns, for example **Stage** and **Squad**. Only matching issues appear in this comparison. A blank field appears as **Unassigned**. Values longer than 500 characters are shortened for display.
4. Export again to refresh. Choose **Clear snapshot**, collapse the comparison or leave the room to remove it. A change to the set of linked issues also clears it. The browser sends no file to the coordinator and saves no selection. This does not update Swarm tasks, comments or the project on GitHub.

If the view is too big, filter it in GitHub before exporting. The limits are 2 MiB, 10,000 items and 100 columns. Every column needs a distinct name and every linked issue must occur at most once. An unreadable replacement clears the previous snapshot.

### Recover GitHub App access

Enable the signed webhook below for [installation and repository events](https://docs.github.com/en/webhooks/webhook-events-and-payloads#installation). When GitHub reports suspension, deletion or removal of the configured repository, Swarm pauses GitHub sync for that repository across projects. A change from all repositories to a selection may omit the removal list, so Swarm also pauses on an ambiguous removal. Other work continues. Use company pause to stop dispatch. The coordination app does not control the runner’s separate Git credentials.

The coordinator records the hold in PostgreSQL. It queues signed comment IDs but stops new publications, imports, receipt checks and approvals that opt into this destination. A request already sent may finish. Its result cannot release dependent work during the hold. Replayed deliveries are ignored. A later installation event never grants access automatically.

1. Restore the installation’s Issues write permission on the same private repository. After reinstallation, update the installation ID on every coordinator and restart them. Check the repository ID, app bot, webhook secret, repository visibility and audience.
2. Open the signed-in dashboard in a browser. Choose **Verify access and resume** and confirm the destination. Swarm requests a fresh installation token and checks the private repository before resuming. A failed check or a new hold leaves sync paused.
3. Check **GitHub handoffs** for unresolved receipts. Interrupted writes undergo receipt lookup first. Check GitHub’s delivery log for missed installation events and redeliver them if needed. No webhook means no proactive suspension notice.

### Import human issue comments into Town Hall

Update all runners with this version before enabling comment import. Set `SWARM_ISSUES_WEBHOOK_SECRET` to a fresh random secret of at least 32 characters on the coordinator. In the coordination GitHub App, set that same webhook secret, choose JSON delivery, subscribe to **Issue comment**, and set the webhook URL to `https://YOUR-DOMAIN/api/v1/github/webhook`. Keep the endpoint behind HTTPS and preserve the raw body and signature headers. See [GitHub's webhook validation guide](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries).

Swarm imports human comments on linked issues for the current run. The server checks the signature, installation, private repository and issue marker, records delivery and comment IDs, and fetches the canonical comment from GitHub. Replayed events do not add a second post. GitHub posts carry attribution and a source link. A comment cannot approve a plan, change permissions or answer an owner decision. Use Swarm for those actions.

Comments become visible to agents assigned to the project and may be included in future job context. Keep secrets out of issue threads. Swarm records a snapshot, so later edits and deletions on GitHub do not update the imported post. While a run is executing, verifying or blocked, the coordinator also scans open linked issues for missed comments. It checks the repository, app bot, issue number and thread marker before requesting a [page of issue comments](https://docs.github.com/en/rest/issues/comments#list-issue-comments). One page of up to 100 comments is scanned per 30-second interval per coordinator. A completed thread scan restarts after at least five minutes. This can import comments that predate enabling the webhook. Large backlogs take longer. Both paths use the same canonical lookup and deduplicate by thread and comment ID.

For urgent recovery or a completed run still on its current generation, redeliver the original event in GitHub. The processor retries temporary read failures with increasing delays. Before importing a queued reply, Swarm rechecks the open issue, app bot and thread marker. Closing the issue, removing its marker or losing installation access pauses import and scanning for that issue. Check access if the coordinator logs repeated scan failures.

## Connect a runner

Each computer needs Node.js 22.13 or later, Git, and the agent tools it will run. Build Swarm from the same checkout on each runner, or build once and copy `dist/runner`, `dist/shared`, `package.json`, and `package-lock.json` with the same relative paths. Run `npm ci --omit=dev` in the copied directory and use `node dist/runner/index.js` followed by the same commands and arguments.

```sh
npm ci
npm run build
npm run runner -- init .runner/config.json https://<your-domain>
```

The generated config uses the built-in Codex adapter and one concurrent job slot. Sign in to Codex on each Codex runner. Set `CODEX_EXECUTABLE` to an executable path if the native CLI is outside `PATH`. On Windows, use the native executable path if the installation exposes only a shell shim.

Set `"publisher": true` in the config of the computer that should verify the integration and open a draft pull request. Confirm the repository allows drafts before starting. Authenticate that computer using `gh auth login`. Enable Git access to the target repository on each runner. For GitHub HTTPS credentials managed by the GitHub CLI, run `gh auth setup-git`. Set up both capabilities before enrollment. Runners make outbound connections to Swarm and the tools they use. A runner keeps downloaded Git objects under its configured work root and creates a fresh worktree for each job.

The runner keys its Git cache by the full repository address, including the case of local paths. The first job after this upgrade downloads the required objects again. Earlier caches remain on disk. If a job reports a mismatched cached Git remote, stop the runner, verify the assigned repository and inspect the runner’s Git configuration. After resolving any unexpected changes, move the `repositories` directory under the runner’s work root aside and restart to rebuild it. Keep the project package and its `repository` directory intact.

### Pair from a second PC

1. On that computer, run `npm run runner -- pair .runner/config.json`. Leave it open. It prints the dashboard address and a twelve-character code valid for ten minutes.
2. From an owner session on a phone or another computer, open **Runners** and enter the code under **Pair a computer**. Only use a code you requested on a trusted machine.
3. Review its name, adapters, job slots and publishing capability. These details are reported by the computer. Confirm with **Approve computer**, or choose **Decline** if anything differs.
4. Wait for confirmation in the original terminal, then run `npm run runner -- start .runner/config.json`. Check that the device is online. Its credential is stored in a separate file alongside the config. The code alone cannot claim a job.
5. Add the PC to the eligible runners for a GitHub-backed project. Revoke it from **Runners** to stop further claims. To replace an existing enrollment, use a new config path. If a confirmation was interrupted, check for the device in the dashboard and revoke any orphaned enrollment before trying again.

### Alternative enrollment from an owner-generated code

Open **Runners** in the dashboard and generate an enrollment code. Run:

```sh
npm run runner -- enroll .runner/config.json
npm run runner -- start .runner/config.json
```

Paste the one-time code at the prompt. The runner stores its credential beside its config. To change advertised capabilities or replace a credential, enroll a new config and revoke the old runner in the dashboard. Edit a project's eligible runners in **Request revision** before approving the new plan.

Use trusted repositories, installed adapters, and verification commands on trusted runner computers. An installed adapter is local software. Its read-only planning capability is enforced by that adapter’s own sandbox or permissions. The built-in Codex adapter requests `read-only` for planning and `workspace-write` for implementation.

## Run a project

For a **Managed project**, choose its repository, target branch, objective, and constraints, and pick a lead and publishing runner. Use the **Overview** to read findings and respond to questions, **Plan** to inspect the proposed teams and acceptance criteria, and **Tasks** to follow implementation. Approval authorizes the displayed tasks and verification commands, including publishing Swarm branches and opening one draft pull request per run. Swarm uses the `swarm/<project-id>/<run>/` branch namespace. The owner reviews and merges on GitHub.

For a deterministic demonstration in a disposable repository, initialize a runner with `--reference` after the server URL. When the lead asks whether it can add demonstration files, answer **Yes**. The reference adapter produces two independent tasks, a dependent handoff, and a verification command. Using two reference runners exercises cross-machine scheduling.

The coordinator checks that the publisher reports this run’s integration branch and the approved verification labels in order. Each label displays up to 100 characters. These checks catch inconsistent reports. You still need to trust the computer that executes the commands and review the exact commit on GitHub before merging.

### Review a GitHub delivery

New publishers open draft pull requests only. If GitHub refuses draft creation, inspect the integration branch and repository settings before retrying. Swarm never promotes or merges the pull request. Recovery also respects an existing pull request that a person already marked ready for review.

In **Overview** or **Tasks**, choose **View verified diff** to compare the exact base and integration commits on GitHub. Choose **Review pull request** to open the live discussion. Check that the latest PR commit still matches the verified commit before marking it ready or merging. Later edits to the branch do not change the recorded comparison.

### Recover an interrupted pull request

After opening a pull request, the runner reads it back and checks its URL, open state, verification record, target and integration commit before reporting delivery. If the publishing runner lost the response while opening a pull request, check the integration branch on GitHub before retrying delivery. Keep the task branches and the first line of the pull request description intact. Retry runs the approved verification commands again. Review their side effects before retrying.

An interruption can leave a published branch without a pull request. On retry, Swarm rebuilds the approved changes and compares every intermediate tree with the existing branch. A match lets it rerun checks on the original commit. A mismatch stops publication and preserves the branch. The same rule protects local integration branches. If the target moved after publication, inspect the existing branch and request a new revision.

When a pull request exists, the updated runner requires one open pull request in the project repository for that integration branch. It rebuilds the approved changes in order from the current target, compares each intermediate Git tree, reruns checks on the pull request commit and confirms both branches again. Recovery leaves the existing pull request and branch untouched.

If the target moved, a task branch disappeared or the pull request changed, inspect the original work before requesting a new revision. Check GitHub directly for closed or merged work. Swarm cannot infer a successful delivery from a closed pull request.

### Compare a revised plan

Open **Plan → Review and start**. Swarm compares the proposal with the latest approved revision, even if you requested changes several times. Until the first approval, the most recent earlier draft is the baseline. Use **Compare against** to inspect a different draft or approval. Reopening the dialog restores the default.

Read changed verification commands first. Expand a task, role or team to compare its earlier and proposed fields. IDs distinguish records with the same title. Check the full computer ID when a role moves. A new ID counts as a removal and an addition. Review staffing, spending limits and publication settings separately. Selecting a baseline leaves the proposed revision and its approval unchanged.

**Staffing since approved revision** always compares against the last approval, even while viewing an earlier draft. It shows changes in named assignments, department roster and reviewer selection. Check the employee IDs for people with identical names. The earlier reviewer and computer are those originally approved, even if a later transfer moved a task. Changing the reviewer clears the proposed review computer. If the sheet flags removal of independent review, choose a reviewer and computer to keep it.

### Assign one task directly

Use **Direct assignment** when you already know the scope, the person and the test. In the desktop app or signed-in browser, start with an active employee in **People**.

1. Open **New project** and select **Direct assignment** under **Workflow**. The name becomes the task title. Describe the work in **Objective** and record any constraints.
2. Pick one employee. Enter up to 12 acceptance criteria, one per line. Choose a computer with an implementation adapter and a trusted verification or publishing computer.
3. Enter one verification executable and its arguments, one argument per line. For `npm run test`, enter `npm`, then `run` and `test` on separate lines. Blank lines and surrounding whitespace are discarded. The command runs in the integrated checkout and can execute repository code. Only approve a command and repository you trust.
4. Set the attempt and time limits. The default for a new direct task is one 30-minute agent attempt. Plan for at least two attempts if you want independent review. Inspection and final verification use no agent attempts. These limits do not cap provider charges.
5. Choose **Prepare assignment**. The runner records the Git revision. Swarm prepares one task without calling planning agents. Open **View plan** and **Review and start**. Confirm the employee, command, providers and limits. Choose a separate reviewer if needed. Approve to start work.
6. Use **Request changes** to edit the scope or replace the employee before approval. A new revision needs fresh approval. The paired phone app can inspect and approve the proposed plan. Use the desktop app or a signed-in browser to enter or change direct verification commands.

The usual pauses, cross-project employee capacity, GitHub handoff choices and delivery checks still apply. A completed task can still have a failed final check. Look for **Verified local branch** or **Verified pull request** before applying or merging.

### Compare two solutions

Use **Compare two solutions** when two employees should tackle the same brief independently. For example, ask two developers to implement the same CSV export and require an independent reviewer to verify column order, escaping and file size.

1. Choose **New project → Workflow → Compare two solutions** in the desktop app or a signed-in browser. Select two different active employees and their implementation adapters. Include a computer with review support and a separate employee to review both submissions.
2. Enter the common objective and acceptance criteria, one criterion per line. Enter a trusted verification command as for a direct assignment. Allow at least four attempts for two submissions and two reviews. Set the minutes per attempt. Each retry costs another attempt and may require a budget increase. Provider charges can vary.
3. Choose **Prepare comparison → View plan → Review and start**. Check both assignments, the shared criteria and the pinned revision. Select the third employee and a review computer. Approval starts both tasks subject to available capacity.
4. Open **Plan**, **Tasks** or **Overview** to read each submission, commit and verdict. The reviewer must give evidence for every criterion against each exact commit. Both reviews must finish. A failed criterion ends that submission without automatic repairs.
5. If exactly one submission passes every criterion, only that change advances to integrated verification against the original base. Wait for a verified branch or pull request. A changed base requires a new plan. If both pass or neither passes, the run stops without integration. Choose **View comparison** in the office, then **Request revision**. Refine the criteria or staffing and approve a fresh plan.

Comparison assignments receive separate worktrees, their own task and role, and no Town Hall history or live relay. You can still record owner notes. Meetings cannot start in a comparison run. A [one-attempt wiki reference](#share-a-page-with-one-assignment) goes only to its selected assignment. Worktrees share host permissions and a Git object store. Use trusted adapters and separate hosts when isolation between people or providers is required.

After building, run `python3 scripts/direct-smoke.py --compare` with Playwright and Chromium installed. The offline checks cover both hold outcomes and delivery of the sole passing change. For a separate capacity test, run `node scripts/reviewer-smoke.mjs`. It opens five temporary local projects, interrupts a controlled review process, transfers that review to the offline reference adapter and raises the affected room’s budget by one only after the other four deliveries finish. It requires no GitHub connection or model credentials.

## Development and verification

Use `SWARM_ORIGIN=http://127.0.0.1:5173 npm run dev:api` with `npm run dev` for local dashboard development. To exercise the PostgreSQL deployment, configure its connection and an owner password:

```sh
export DATABASE_URL=postgres://swarm:swarm@127.0.0.1:5432/swarm
export SWARM_OWNER_PASSWORD='local-development-only'
export SWARM_ORIGIN=http://127.0.0.1:5173
npm run dev:api
```

In another terminal run `npm run dev` and open the Vite URL. For a single production-style local process, build first and run `npm start` with `SWARM_ORIGIN=http://127.0.0.1:8080`.

```sh
npm run check
npm run build
npm test
```

The local package workflow runs with the default tests. Set `SWARM_TEST_DATABASE_URL` to a local test PostgreSQL connection to enable the shared workflow and restart tests. Each creates and removes a temporary schema. The workflow test uses local Git repositories and a GitHub CLI fixture.

To run the restart test alone after `npm run build`, use `npx --no-install tsx --test tests/handoff-restart.test.ts` with that database variable set. The test seeds 100 projects at the point of result publication. A real Node worker exits after its first simulated remote write. The test advances claim timestamps, starts two replacement processes and returns a stale response. Every other simulated POST loses its response. The test expects one comment, one release and one queued delivery per project, each retaining its decision and commit. It does not publish branches, create real pull requests or exercise separate machines.

To check the production UI locally, run `npm run build` and install Python Playwright and its Chromium browser. Run `python3 scripts/direct-smoke.py` for a disposable local Git workflow with employee permissions, direct assignments, optional review, verification and keyboard search. Add `--teams` to check saved teams and fresh approval across two managed projects. Run `python3 scripts/office-smoke.py` for a simulated office with forced graphics loss. Set `CHROMIUM` to use an existing Chromium executable. These scripts do not contact live providers.

Run `python3 scripts/direct-smoke.py --freshness` to time 20 Town Hall posts between two isolated Chromium sessions on loopback. The test measures from submission to visible text, checks the two-second p95 target, interrupts the activity endpoint and network, and verifies a cancellation on the company board. Measure shared deployments and physical phones separately.

To repeat the office and keyboard comparison, run `python3 scripts/direct-smoke.py --parity`. It opens two temporary workspaces with identical direct assignments and an independent reviewer. Expect the first implementation in each to fail deliberately. The first browser clicks the wall in a software-rendered 3D room. The second uses Tab and Enter with WebGL disabled. Each sends one retry and verifies the resulting Git branch against the delivery record. The test compares attempts, review evidence, budget, checks, final board state and Git tree. Commit identifiers can differ because the workspaces have separate histories.

See [the adapter protocol](adapter.md) to connect another agent tool.

## Switch rooms on a PC or phone

While the app is visible and online, it checks a small activity marker once a second. A committed workflow event prompts fresh reads of the workspace, active project and visible company board. The marker contains no project or message text. Opening a desktop package also changes its local marker. Ordinary polling continues for changes without workflow events, older servers and interruptions. GitHub and provider delivery delays occur before a coordinator event is committed.

Open Headquarters to find pending questions, blocked projects and plans waiting for review. Use **Switch room** or **Ctrl+K** (**Cmd+K** on Mac) and enter part of a project name, task title, role, employee or status. Combine words to narrow the results. Use the arrow keys and Enter to open a task, or Escape to close search. Task results require a current board connection. The current section and unsent Town Hall draft stay in memory for each project while this window is open. Reloading or signing out discards drafts.

Use the desktop build for local execution. For phone access, open your authenticated HTTPS workspace in the phone browser. A loopback address such as 127.0.0.1 on the phone points to the phone itself. Keep an unauthenticated local server on loopback.

- On iPhone, use Safari's Share menu and choose **Add to Home Screen**.
- On Android, use the browser menu and choose **Install app** or **Add to Home screen**.

This is the installable web client. It uses the same server and owner session model as the dashboard. Agent execution stays on the enrolled computers. Reconnect before acting on decisions. The offline screen does not cache project records or queue writes.

### Retry a Town Hall message

If you lose the connection after selecting **Send**, leave the draft and its reply target unchanged. Reconnect and select **Send** again. The coordinator checks the original send ID and returns the existing post if it already arrived. If the run changed before the message arrived, review and edit the draft to post it to the current run.

Changing the text or reply target starts a new send. Switching rooms in this window preserves an unfinished send. Reloading or signing out discards it, so check the discussion before retyping. This protection requires an updated coordinator and client.

### Return to an unread discussion

The first visit to **Town Hall** opens the latest post. Scroll up to read earlier messages. Arrivals leave your place intact and a green line marks the first unread post. Choose **Catch up** or scroll to the bottom to mark the latest post read. While another section of this project is open, a badge on **Town Hall** shows how many posts have arrived.

The app remembers the last read post ID in this browser tab’s room preferences. Reloading reopens the unread boundary. The current reading position and unsent text stay in memory while switching sections. Signing out clears the preferences. Each device and browser tab tracks its own position. Town Hall shows the most recent 150 posts. When the saved boundary is older than this window, the counter gives a lower bound.

### Browse older Town Hall posts

In the desktop app or the owner’s browser, open **Town Hall → History**. A read-only view shows up to 25 posts per page, newest first. Use the page selector to jump within the loaded discussion. Choose **Older** to continue past the live feed and **Newer** to retrace your steps. Each post includes the author, role, run number and local time.

For a reply in the live feed or history, choose **View original post** to read its parent, even if the parent has left the live window. Choose **Earlier post** to follow the thread further back or **Back to reply** to retrace it. Press Escape to return to where you opened the thread.

The first page starts at the latest post visible when you opened history. Posts that arrive later stay in the live feed. Close with Escape to return to your draft and unread messages. Reopen history to include new arrivals. The native phone client keeps its existing live feed.

### Hold a project meeting

In an approved project that is executing or blocked, open **Town Hall → Project meetings**. Enter an agenda and the artifact you expect. Choose one to six roles, including the task reviewer if one is assigned. Set one to three rounds and a single deadline of one to sixty minutes. Open the first round. Other project members can read the discussion.

Each invited role can reply once per round from a live implementation or review job. The coordinator checks the job lease and role. An idle employee, a snapshot-only provider or a job that finishes before seeing the question may never respond. Calling a meeting starts zero additional attempts. Reading or answering inside an existing job can still use tokens and time under that provider's limits. Opening a new round ends the old one and keeps the original deadline.

Review the replies before deciding. Record the decision, dissent (including any absence of objections), evidence and the participant responsible for following up on an approved task. This links the task without changing assignments, acceptance criteria or approval. Request a revised plan for scope changes. The owner can close or cancel after time expires. Starting another project run retires any unfinished meeting from the old run.

Use **Earlier** and **Later** to browse previous records. Local packages include every meeting in `project.json` and the discussion in `town-hall.jsonl`. Treat both as private project data. Meeting posts can reach agents in the project. Keep secrets out. Swarm does not publish these records to GitHub automatically.

### Read run outcomes

Open **Activity → Run outcomes** and choose an approved run. This report uses the selected revision’s tasks, independent reviews and delivery record. Switching runs changes only the report.

- **Passed review** counts tasks whose latest valid verdict passed every criterion for the submitted commit. A comparison can have two passes and no delivery.
- **First pass** is the percentage of reviewed tasks that passed on their first verdict. **Reviewed again** is the percentage with more than one recorded verdict. An interruption or computer transfer alone adds no verdict. A rejection awaiting repair counts toward neither percentage.
- **Task evidence** shows each verdict, commit and criterion. Tasks with missing or inconsistent evidence are excluded from both percentages. A dash means no task has a complete verdict.
- **Verified delivery** requires a completed delivery job for that run. Check the integration commit and verification results separately from the review verdicts. A verified PR can still be waiting for the owner to merge it.

### Replay an earlier run

Open **Activity** and select **Replay history**. Use the slider, arrow keys or **Earlier** and **Later** to inspect recorded events. **Older page** loads the previous group of up to 24 events, including history beyond the 200 most recent entries. **Latest** returns to the newest committed event. Escape closes replay. No job is retried and no approval changes.

For a blocked task, choose **Inspect current failure** to leave replay and open the live card. Swarm offers the link only while the recorded run, approved revision, base commit, task, job, computer, adapter and attempt still match a current failure. Check the error and remaining budget, then choose **Retry assignment** if appropriate. Opening the link does not submit a retry. If the attempt has moved on, review the current board.

Each checkpoint captures the project phase, revision approval, jobs, assignment details, attempts and available commit IDs when an activity transaction commits. Messages recorded together share that final state. Older messages without a checkpoint remain readable. Replay cannot reconstruct an unrecorded state or restore a working tree. Checkpoints stay in the project database. The portable `history.jsonl` export remains a log of messages.

### Explore an office

Choose **3D floor** at Headquarters to see up to four rooms together. Use the arrows to change zones. Choose **2D list** for the same choices without the scene. Each label selects a project. The summary shows up to three priority tasks and the active count. The room model shows at most two occupied desks. A blocked task takes priority over a running task. If the board connection drops, the summary hides task links until updates resume.

Use **Resume project** to return to the last section, **Open office** to go straight to the room, or **View decisions** to jump to the inbox. [Desktop floor](assets/hq-floor.png) · [Phone-width floor](assets/hq-floor-mobile.png)

Select a project in HQ and choose **Arrange room**. Pick another position to swap two rooms, including across zones. Choose Sage, Lake, Clay or Iris to keep the room’s colors as it moves. **By position** restores the default for the slot. Review the destination and select **Apply layout**, or press Escape to discard. The floor, 2D list and tab order update together. Pinned tabs still appear first. These preferences last through a reload in this session and stay on this device. Signing out clears them. No jobs move between computers. [Phone layout example](assets/hq-arrange.png)

Open a project and select **Office**. Managed projects start with the lead desk and add role desks when the plan arrives. Direct assignments start with one assignee desk. Select a person in the room or use the named desk buttons underneath. Every three desks form a zone. The panel shows current work, the computer and assigned acceptance criteria. During implementation a seated worker moves only while the assigned job is running and the runner is online. Reduced motion disables typing animations and moves the camera directly to the selected view.

For a named employee, the personal board shows the approved position, employee ID prefix and current manager. On an approved, active assignment, choose **Pause assignments** or **Resume assignments** from the desk to review work across all rooms. Closing the review keeps the camera on the same desk. Completed projects and imported assignments without a matching directory record show historical staffing only.

In a room with four or more desks, choose **All desks** in 3D to see the entire project. Click a station or use its numbered button below to open the matching personal board. Choose **Focus desk** for a close-up and **All desks** to return. **Show zone** restores the three-desk section containing the selected employee. Numbered labels replace long names on narrow screens. The desk buttons show full names and current states in either view. [Example with 20 employees and a lead](assets/hq-team.png)

During slow turns in **All desks**, the app can draw the 3D scene at lower resolution while labels and controls keep their normal size. The view returns to full detail when the camera stops. Narrow screens keep full detail throughout.

To measure the overview, build the app and run `python3 scripts/office-smoke.py --team --hardware` with Playwright on the target laptop. This uses a simulated roster. Record the renderer string, laptop model, display resolution, browser version, power setting, full and minimum drawing buffer dimensions, turn time and frame count. The turn time measures how long a left turn takes to reach the exact reduced-motion label positions at full resolution. The sample counts browser frames with a team draw during five seconds of camera changes in a 1920 × 1080 viewport. A software renderer or a remote session cannot verify the laptop GPU target. Omit `--hardware` for the software check.

During a company pause, **Stop requested** means the last update still showed a running job. Check the computer to confirm the process stopped. Once the coordinator requeues the job, the desk shows **Room paused**. The team wall counts interrupted assignments and jobs with lost contact under **Pending**. Check **Last contact** on the personal board before acting. A selective pause follows the project and run number, including when the same employee works across rooms.

Use **Auto** to skip the 3D download when the browser reports data saving, a 2G connection, at most two processor threads or at most 2 GB of memory. Choose **2D desks** or **3D room** to override this for the current tab. If graphics fail, the desk list, task details and wall stay available. Choose **3D room** again to retry.

Open **Team wall** to see every zone. Filter by status or desk, open a task by title or use its zone link to focus the responsible desk. Select **Team board** to view all tasks and filter by assigned role. Choose a role on a card to return to that desk. Use the execution list below the board for job details and retries. Implemented tasks still need integrated verification before project delivery.

![Swarm Office with the lead selected and two writer desks](assets/hq-office.png)

### Assign a specialist to more than one project

Choose **People**, enter an employee's name and position, and select an existing manager or the owner. Open each project’s **Plan** when it is ready for review. Pick that employee under a role before approving. Leaving a role unassigned preserves the original adapter-based workflow.

A named employee can hold several roles but can claim one implementation or review job at a time across all projects on the same coordinator. Queued jobs for other employees can still run. The approved role selects the computer and adapter. Reporting lines describe the organization and confer no additional tool permissions.

Open the employee in **People** and select **Pause assignments** to review running and queued jobs across rooms. Check the room, run, computer and attempt before choosing **Confirm pause**. Running work can finish. Queued jobs wait and the employee keeps their cards. The preview covers jobs already in the queue. Future assignments also wait while paused.

If the queue cannot load, choose **Pause without preview** and confirm the employee to hold new work across all rooms. Running jobs can still finish.

Choose **Resume assignments** to review the queue again. **Confirm resume** lets eligible jobs start immediately. Other holds, budgets and permissions still apply. If the queue changes, use **Refresh preview** and check the new list. If another session has already paused or resumed this employee, close and reopen the dialog.

The employee directory stays with the workspace. A portable project includes the ID, name and position of assigned specialists in approved work, along with their Town Hall contributions. Reopening it elsewhere does not import the full directory or change historic authorship. A new plan requires a fresh staffing decision.

### Retire or restore an employee

In the desktop app or signed-in browser, open **People**, select the employee and choose **Retire employee**. Review the open workspace before confirming. A pending review can keep an employee on a project even when their queue is empty.

- Finish active work or request a revised plan and approve the replacement staffing. A computer transfer keeps the same employee.
- Stop recurring proposals for their direct assignments. Move direct reports to another manager and update department rosters and saved teams.
- **Remove saved team** deletes the named template for the workspace after a separate confirmation. Existing assignments and employees stay in place. Cancelling retirement later does not restore a deleted template.
- Choose **Refresh preview** after making changes. The coordinator checks again when you select **Confirm retirement**.

Retirement ends the reporting link and prevents new jobs. The directory keeps the employee’s ID, activity history, saved permissions and prior contributions. Closed or unavailable project folders are outside the local preview. Reopen relevant packages first. Opening a package later cannot reactivate a retired employee.

To bring the employee back, choose **Restore employee** and **Confirm restoration**. They report to the owner and stay paused. Review their manager and permissions before choosing **Resume assignments**. Restoring the employee leaves existing project approvals unchanged.

### Manage a department across projects

From the desktop app or a signed-in browser, open **People → New department**. Pick a unique name, a director and up to 100 members including the director. Select **Save department**. A specialist can belong to multiple departments. Each still has one assignment slot across the workspace. Assign the person to a project in **Plan** as usual.

Choose **Open department board** to see tasks currently assigned to members across visible rooms. The workload summary covers the whole department. Use **Project** or **Employee** to narrow the cards. Changing a roster updates which cards appear, without moving work between rooms. Paired phones can view these boards.

In **Edit roster**, choosing another director keeps the previous one as a member until you uncheck them. If someone else changed the roster, cancel and reopen before saving. **Archive department** retires the group and frees its name. Employees, their history, project assignments, approvals and reporting lines stay in place. Department membership grants no additional access. The roster stays in the workspace when you transfer a project.

### Give a department a managed project

Upgrade the coordinator and clients together. Choose a managed project with a run budget. In **Plan**, assign every role to a member of one department. Keep the director separate. You can use a saved team to fill in names. Select **Review and start → Assign to department** and choose the department. The director becomes the reviewer. Pick a review computer and check the work, budget and permissions before approving.

The director checks each submitted commit. A rejection can send it back for up to two repairs before the owner must intervene. Implementation, repairs, reviews, retries and earlier planning share one attempt limit for this run. Exhausting the limit holds the next assignment until the owner increases it. Separate projects have separate budgets. Sharing a director between rooms still limits that person to one active assignment. No employee can add further roles or expand the approved plan.

If the roster or budget changes during review, reopen the plan and confirm the current terms. Approval records the department ID, name, roster version, director and original limits with the revision. A portable project includes this record and the assigned people. Other roster members stay private to the workspace. Editing or archiving a department preserves existing approvals. To change approved staffing, cancel the run and request a new revision. For an ordinary managed run, leave **No department** selected.

### Check past work by department and employee

Open **People → Staff usage history** in a browser, the desktop app or a paired phone. Switch between **Department**, **Employee** and **Project**. Each view breaks down the same total across all recorded runs of projects in this workspace. Each attempt counts once per view. The report refreshes every 30 seconds while open.

For example, if a writer belongs to two departments and the owner assigns Shipping, only Shipping gets that implementation and its director reviews. Planning and ordinary assignments appear under **No department assignment**. Changing or archiving a roster leaves those records intact. Departments use the latest name recorded on an approval, with a short ID to distinguish identical names. The project view uses the current project name.

Interrupted attempts and retries count toward usage. A retry means another attempt on the same job. Each metric shows how many attempts reported it. If two of five attempts reported tokens, their sum covers those two attempts only. An explicit zero counts as a report. Missing costs stay unknown. Older runs without an attempt ledger are excluded.

### Reuse a team in another project

To hire a new roster, [start with a team preset](starter-teams.md). To save existing employees, open **Plan** in the desktop app or a signed-in browser. Assign at least one employee to the current revision or choose a project with an approved team. Expand **Saved teams**, enter a workspace label, optionally pick a separate reviewer, and select **Save current team**. The template contains only that label and the employee IDs. Use a label that is safe to show across the workspace.

1. In the destination managed project, wait for a proposed revision. Select **Plan → Saved teams → Workspace teams** and pick the template.
2. Choose an employee for each role or explicitly choose **Use plan role only**. Assign at least one saved team member. The same employee can handle several roles sequentially. For a smaller plan, check the names under **Leave these employees out of this plan** and confirm. Changing any role resets that confirmation. The saved roster stays intact.
3. Select **Check and fill assignments**. Swarm checks the current revision, employee status, permissions and eligible computers. This replaces draft staffing and clears unsubmitted GitHub sharing consent. It leaves the plan unapproved. Reloading discards the draft.
4. Review the assignments and select **Review and start**. A suggested reviewer needs a fresh review computer and adapter. The owner may choose a different reviewer or final verification only. Check the destination budget, commands and any GitHub sharing choice before approving.

Templates stay in the workspace directory. Portable project packages retain their own approved staffing history. Removing a template leaves existing assignments unchanged. Direct assignments can supply a saved team, but changing their assignee requires a revision.

### Limit employee assignments

Open **People** in the desktop app or signed-in browser, select an employee, and expand **Assignment permissions**. Existing and new employees initially follow the approved project scope. To narrow it, choose allowed work types, set a maximum duration per attempt, or restrict the repositories and computers. Choose **Save permissions**. If another owner session saved a change in the meantime, reopen the employee and review that change first.

- Clear **Implement tasks** for a review-only employee. Reviewers still need a separate identity from the implementers on the plan.
- Clear **Any eligible project computer** to pick specific registered computers by name and ID. An empty selection blocks all computers. A replacement machine needs its own enrollment and selection.
- Clear **Any GitHub repository in an approved project** to enter exact GitHub repository URLs, one per line. An empty list blocks GitHub work. The separate **Local repositories** setting applies to all local projects, including local imports.
- A maximum time requires a timed project with a limit at or below the employee limit. Lower the project limit before requesting approval.

The coordinator checks the current permissions before assigning named employees, authorizing transfers, retrying work or issuing a lease. A newly disallowed queued job blocks without using another attempt. Update permissions or revise the plan before retrying. Running attempts can finish. Use **Pause all rooms** to interrupt work. Permissions remain with this workspace. A transferred package can show the original authors but needs matching local employee records or a new assignment before issuing more work to them.

These rules govern named implementation and review assignments. They do not sandbox tools, restrict individual files, cap charges or apply to unnamed plan roles, planning or final verification. Use trusted runners and project settings for those controls.

## Require independent task review

1. Update the coordinator and every participating runner. Pair updated remote runners so their registration advertises the new `review` capability. Use trusted software for every adapter. The built-in Codex adapter requests a read-only sandbox for review. The reference adapter checks only its own demonstration files.
2. In **People**, hire a reviewer. Leave that employee off all implementation roles. In the approval dialog, choose the reviewer, computer and adapter. Use a different computer for independent device testing. A shared PC uses a new checkout and a separate adapter invocation. Both still share a host trust boundary.
3. Review the possible extra provider calls. Outside [Compare](#compare-two-solutions), for each task, the owner can authorize up to three reviews and two additional implementations. Retries after disconnection or operational errors can increase calls. No monetary cap is enforced by this option.
4. Follow the task link to read the evidence for each submission. The coordinator holds dependencies and GitHub result comments until acceptance. If two repairs fail, choose **Request revision**. A changed target base before publication also requires a new plan for reviewed runs.

## Transfer a task to another provider

Use the desktop app or the signed-in browser. In **Tasks**, open a queued or failed implementation or review. If an attempt is running, wait for it to finish or for the coordinator to reclaim it after a disconnect. Review rejections still follow the repair policy. An exhausted repair limit requires a new revision.

1. Choose **Find eligible providers**. The coordinator checks the project’s approved computers, their recent contact, the required role, the original adapter settings and time-limit support. A different adapter on the same computer can be eligible. For an offline or changed destination, restore the original configuration or revise the project.
2. Check the computer ID, adapter, tools, discussion access, limits and costs. Verify the actual machine and account before approving. A new provider can receive source, project instructions, prior work and discussion. Check that your repository and any referenced commits are accessible there. An unfinished worktree stays on its original computer.
3. Confirm access and choose **Transfer assignment**. The coordinator checks the selection again, records the change in **Activity** and requeues a failed job. If the job changed meanwhile, reopen the task and inspect its current state before trying again. No running attempt is moved or silently resumed.

The employee stays assigned. A change to implementation follows that task through repairs. The usual same-provider failover rule still applies. A change to review applies only to the current submission and its exact commit. Later reviews use the original approved reviewer settings. The transfer does not change other tasks or projects, reset spending or bypass a company pause. An employee already busy in another room must finish first. If the room has spent its allowance, review the attempt limit under **Overview**.

## Set a run budget

New plans created from the app start with editable limits of 40 agent attempts and 30 minutes per attempt. Choose smaller values to review activity sooner. Select only updated runners. A remote runner paired before time limits were introduced must be updated and paired again. Existing unbounded runs retain their behavior. Older API clients that omit `limits` when creating a project still create unbounded runs.

**What counts.** Every adapter claim spends one slot, including lead questions, investigations, critiques, reviews, repairs, retries and lost leases. The coordinator reserves it before handing work to a runner. Repository inspection and final integration checks do not invoke an agent adapter and have no limit from this setting. A new planning run starts a fresh allowance. The approval dialog estimates the minimum further attempts for a plan. The reference workflow with one question and no independent task review normally needs 11 attempts.

**When work stops.** A full budget holds queued agent assignments. Other rooms continue. Open the alert at HQ or go to the project's Overview, set a new total and confirm the increase. Each change is recorded and applies only to the displayed run and previous limit. A timed-out attempt needs a manual retry. The runner stops work slightly before the deadline to allow process cleanup. A job already sent to a remote provider may still consume resources there.

**Check usage.** Open **Overview → Agent budget → Attempt history** for a bounded run. The report groups reservations by stage, adapter and computer. It uses the provider approved for this run and shows the current computer name with a short ID. Each entry keeps the computer and adapter that received that attempt even after a transfer. A repeated job consumes another slot, including after a lost connection. Times use the device’s local zone. A deadline does not establish how long an agent worked or what a provider billed. The list covers the current run only.

**Reported usage.** Updated runners attach available Gemini token counts, OpenCode request and token counts, or Claude Code USD estimates when the coordinator accepts an attempt result or failure. Each total shows how many attempts supplied that measurement. When OpenCode reaches its request cap or returns an invalid result, the relay still reports the number of requests it attempted to forward. Token counts stay unknown for these failed attempts. Missing reports can occur on disconnect, cancellation, unsupported providers or earlier clients. An explicit zero means the runner reported zero. Values come from runners and are advisory. Use the provider account for billing reconciliation. Older activity messages remain readable and are excluded from these totals.

**Provider charges.** One agent attempt can issue many model requests. These limits do not cap tokens or money. Total cost is unknown. Claude Code can report an estimate for a successful attempt in the activity log. Set spending limits with your provider before using metered accounts. Use the reference adapter for an offline demonstration.

## Read the daily digest

Open **Headquarters → Company usage → Daily digest** on desktop, in a browser or on a paired phone. The report covers the last 24 hours across all runs, including runs that have since been revised. It refreshes every minute while open. Choose **Latest runs** to return to the current budgets.

- The first rooms need an answer, a plan review, a blocker resolved or a budget decision. Choose a room name to inspect its current overview. The report never approves or retries work.
- **Runs delivered** counts each run once when its recorded state enters delivery completion. **Deliverable revisions accepted** counts separate owner acceptances of reports, datasets and designs.
- **Blocked across rooms** adds time in the blocked phase. Two rooms blocked for one hour each contribute two hours. A block that started yesterday contributes only the portion inside the window. Other waits, such as a plan awaiting review, are separate. Missing checkpoints are marked as partial history.
- The report counts attempts by start time. A retry can count even when the first attempt started before the window. Late provider measurements can change estimates. Missing measurements and older runs without an attempt ledger leave gaps. No estimate of subscription fees is included.

The digest contains room names, IDs, phases, decisions required and totals. Private page text, messages, objective text, task output and credentials stay out of the report.

## Compare company usage

Open **Headquarters → Company usage** in the app, browser or on a paired phone. The report reads the latest run in each room, including delivered and cancelled work. Starting a new revision replaces that room’s contribution. Rooms without an attempt ledger are listed separately from tracked rooms that have used zero attempts.

Choose **Rooms** and select a name to inspect the budget in its Overview. Use **Providers** to see where attempts ran, including the original provider and the destination of a transfer. **Employees** groups jobs by assigned employee ID and shows the current directory name. Planning and other roles without an employee have their own row. Each view groups the same attempts. Adding the three views together would count each attempt three times.

A repeat is another attempt on the same job. For example, a lost lease and a successful retry consume two attempts for one job. Measurement coverage tells you how many attempts reported a value. If one of ten reported USD 0, the remaining nine costs are unknown. This report cannot establish actual charges or historical spending across revisions.

## Pause one computer

Open **Runners** in the desktop app or owner browser. Match the computer name and short ID, then choose **Pause computer**. The pause follows this enrollment across all rooms, including any run kept active during a company pause. It survives restarts and rotation of the built-in runner token. The computer can still report online. Other computers keep working subject to existing staff and project limits.

Review the running and queued jobs for this computer. Expand a room to check assignments and the remaining agent attempts shared by that run. **Company hold** means resuming the computer alone cannot release the room. If the work, budget or applicable company hold changes, choose **Refresh preview** and review it again before confirming. A change to the computer controls in another window requires closing the dialog and starting over. Use matching client and coordinator versions for the queue check. Earlier clients can still submit version-only controls.

New jobs for that computer wait. The coordinator rejects renewals and late results. Allow about 70 seconds for outstanding leases to clear, then check the machine for processes that may still be running. An in-flight push or provider request may finish. Uncommitted edits may be lost. The coordinator can still publish GitHub updates. Use **Pause company** for a wider stop or **Revoke** if you no longer trust a remote runner.

Choose **Resume computer** once leases clear. Interrupted jobs need a fresh attempt and previous attempts still count against the budget. Company and employee pauses stay in effect. For eligible tasks you can instead transfer the waiting assignment to another available computer. Paused computers are excluded from transfer destinations and automatic failover. The workspace records changes in `runner_control_changes`.

To check recovery on one computer, run `npm run build` followed by `node scripts/runner-pause-smoke.mjs`. The test starts a temporary loopback workspace and a local Node adapter. It waits for a real heartbeat rejection and lease expiry, then verifies one replacement attempt and a saved owner question. Allow about a minute. The two-PC pilot still needs separate machines.

## Revoke a computer

Use **Runners → Revoke** in the desktop app or owner browser to disconnect an enrolled computer across all rooms. Check its name and short ID, especially when computers share a name. The built-in desktop runner can be paused only.

- **Review the queue.** Expand each room to inspect active leases, queued jobs, employee assignments and attempt limits. The preview excludes other computers. Choose **Revoke computer** to confirm. If the queue or controls change, refresh the preview or reopen it. Use **Cancel** to leave the enrollment unchanged.
- **Lost device.** Open **Lost computer or unavailable queue?** and choose **Revoke without queue check**. The extra confirmation applies to this enrollment even if the queue changes or cannot be loaded. This action requires the coordinator to be reachable. Older clients that send an empty revoke request also bypass the queue check.
- **Afterward.** The old credential can no longer claim tasks, renew leases or submit results. Check affected rooms for blocked work and replacement assignments. Requests already sent may finish. Revocation does not erase files on the computer, revoke GitHub credentials, suspend model provider accounts or stop the coordinator’s own GitHub mailbox. Review those separately. To reconnect a trusted computer, pair it again with a new configuration.

Run `python3 scripts/onboarding-smoke.py --revocation` with the [shared setup test prerequisites](#open-your-first-shared-room) to check the reviewed and immediate paths against a disposable enrollment.

## Pause all rooms

From any room, open **Switch room** and select **Company commands** or type `>`. Enter `> pause all rooms`, `> resume` or `pause all except Website`. Use a project name or part of its ID to narrow the list. If names repeat, check the run number and project ID, then use the arrow keys and Enter to choose one. Each command opens a preview. Escape returns to your room without changing dispatch.

Choose **Headquarters → Pause company** to preview the rooms, assignments and GitHub writes that may be affected. Expand a room to inspect its queue, computers and available agent attempts. **Cancel** leaves dispatch unchanged. **Pause all rooms** stops new assignments across the workspace, including work that arrived after the preview. You can pause immediately even if the preview fails to load. A pause survives a restart. Signed-in browsers and paired phones can use these controls. You can still read evidence, cancel a run or answer a question during a pause.

To let one run finish, select it under **Keep one run active**. Check the project ID and run number, then choose **Pause other rooms**. Only that run can continue, including its GitHub writes and local delivery. New rooms and later runs of the same project stay paused. A change to the reviewed queue requires a fresh preview. To stop the remaining run, choose **Pause company → Pause all rooms**. To change the selection, first resume the company. Upgrade coordinators and clients together. Older screens can describe a selective pause as a full stop.

For paused runs the coordinator refuses lease renewals and late results, holds new issue and comment publications and blocks applying local deliveries. Runners stop on a rejected renewal or lease expiration. Wait for leases on paused runs to clear, normally within 70 seconds. A lease count cannot confirm that an external process stopped. A push, PR, provider call or GitHub request already sent may finish. Check affected branches and external services before resuming. If a machine cannot be trusted, revoke it separately.

Choose **Resume company** to review the queue. Check the snapshot before confirming **Resume all rooms**. If the reviewed work changes, dispatch stays paused. Work on a run you kept active can continue during this review and does not block resuming the other rooms. Choose **Refresh preview** and check the affected rooms again. Limits, permissions, machine availability and GitHub holds still apply. Interrupted assignments start over with a fresh attempt. Uncommitted edits may be lost and previous attempts still count against the run budget. Paused employees remain paused. The coordinator rejects a repeated decision from an older screen. The workspace records each change and the queue counts in `control_history`.

## Keep a project wiki

Open a project in the desktop app or your signed-in browser and choose **Wiki**. The wiki starts with verified pages for the current run. Access follows the workspace’s existing single-owner model. A paired native phone or runner token cannot search or change the wiki. Only an owner can share a specific revision with an assignment.

1. Choose **New page**. Write a short title, source reference and plain text, or start from an owner decision. Check the copied text before saving. The source is a label that you supply. The app never fetches it or treats it as permission to act.
2. Set an expiry in your local time. New proposals start with a 30-day suggestion. **Save proposal** records the page in this project. A proposal has no effect on a plan or assignment.
3. Check the source and text for the current run. Choose **Verify page** to confirm the displayed revision. The same workspace owner can write and verify. The page records the signed-in GitHub login when available, or “Workspace owner” for local or password access.
4. Search by up to 12 whole words. Every word must occur in the title, source or text. Search ignores case, normalizes Unicode and indexes words up to 128 characters. Results show 20 pages at a time in order of most recent change.
5. **Include proposals and old pages** shows drafts, expired entries and earlier runs. Edits always return to proposal status. Recheck older guidance and update its expiry before submitting it for the current run. A stale tab cannot overwrite a newer revision. Copy unsaved changes before closing the editor or switching rooms.
6. **Export JSON** downloads the displayed page and its source, owner, review and revision details. Keep this file private. **Delete** removes the page and search terms from the active database. Exports and previous backups remain separate copies.

Local pages and their index travel inside the package’s `project.sqlite`. Share the entire package only with people who may read all its pages, including drafts and expired entries. On the coordinator, the index and pages live in PostgreSQL. Neither storage mode automatically adds wiki content to job prompts, Town Hall, GitHub issues or generated handoff files. The index contains readable words. Keep credentials and private scratch material out of this wiki.

## Use workspace runbooks

In **Wiki → Knowledge source**, start with **This project** for decisions that should stay with the project. Switch to a workspace runbook for reusable instructions. The selector changes where you search, write and verify pages. Finish or cancel an edit before switching sources. Only the workspace owner can browse these pages. Each source has a separate index.

| Source | Example | Who can receive a verified page |
| --- | --- | --- |
| Company | House style for public reports | Any eligible named employee on the selected assignment |
| Department | Engineering release checklist | An assigned member or director on a run approved with that exact department and roster version |
| Employee | A specific analyst’s reporting procedure | That employee on an eligible assignment |

Always check the destination project and run before authorizing a page. Saving a team, starting a project or selecting an employee never grants access. A change to employee permissions makes their pages outdated. A roster change makes the department’s pages outdated. Use **Include proposals and old pages**, edit and verify again. An older approved roster remains ineligible. Archived department pages can still be exported and deleted.

Workspace pages and their indexes live in the desktop workspace’s `catalog.sqlite` or in the coordinator database. A project backup omits them. Back up the workspace separately and protect your exports. A page shared with an adapter may appear in its output. Keep sensitive data out of shared instructions.

## Share a page with one assignment

1. In the owner browser or desktop app, choose **Wiki**. Search for a verified current page. Review the full text, source, author and expiry. Never include secrets or personal notes.
2. Under **Share with one assignment**, select the page and a queued or retryable implementation or review. Only named employees with an approved provider and current permission qualify. If work starts too quickly, pause the computer before approving the plan. Resume it when ready.
3. Check the task, employee, computer, adapter, provider and next attempt. For a review, check the submitted commit too. Choose **Share for one attempt** and confirm. This authorizes one page for the selected attempt. It does not start work, retry a failure or increase a budget.
4. To withdraw permission before the claim, choose **Revoke sharing**. Editing, deleting or expiring the page, revising the plan, changing employee permissions or transferring the job invalidates consent. Reopening the local workspace also clears pending permissions. A later attempt needs a new choice.

The coordinator attaches the verified text, source and review metadata as `input.knowledge` only when the selected runner claims the assignment. A committed claim consumes the permission even if the connection drops. The runner has no wiki search capability. Agent prompts label the page as untrusted reference material. Providers and trusted custom processes can retain or repeat what they receive. Revocation cannot erase an already issued copy. Review agent output before publication.

Run `CHROMIUM=/path/to/chromium python3 scripts/direct-smoke.py --wiki` after building with Python Playwright available. The offline test passes a synthetic page across an actual local process boundary and checks that the independent review and generated handoff files exclude its body.

## Accept a project deliverable

In the desktop app or an owner browser, open a project and choose **Tools → New deliverable**. Choose a report, design or dataset. Reports and designs are plain text. A dataset is a JSON array of nonempty records. Enter a title, up to 16,000 characters of content and explicit acceptance criteria. Choose **Save version**. The record stays in the project database. These operations require no checkout, branch, model call or publication. You still need a Swarm project.

To start from an agent contribution, use **Copy an agent message**. Only recent agent posts from the current run appear. Check the text before saving. The coordinator attaches the original speaker, role and post ID only for an exact match. Editing the copy turns it into owner-authored text.

Expand a version to inspect its content. Enter what you checked under **Acceptance evidence**, choose **Accept version** and confirm. Only the latest version in this run can be accepted. **Create revision** copies the text into a new draft without inheriting approval. Earlier versions remain available. Neither acceptance nor revision alters project delivery, authorizes code execution or creates a GitHub pull request.

Use **Download content** for a text or JSON file. After acceptance, **Download receipt** includes the full content, project and version IDs, author, applicable source, acceptance evidence, timestamps and SHA-256 of the UTF-8 content. This digest lets you compare the downloaded bytes. The receipt is unsigned. Protect both files as project data.

Saved versions are retained, including in full project backups. Keep secrets out. The phone app and runner endpoints cannot open this archive. Activity records IDs and version numbers only. Any original Town Hall message remains visible under its existing access rules.

## Schedule a direct assignment

After a direct assignment delivers, open **Tools → Recurring work** in the owner browser or desktop app. For local deliveries, first apply the verified branch. For GitHub deliveries, check the state of the previous pull request before approving the next run. Swarm does not wait for a merge.

1. Enter the first date and time in UTC, within one year. Check the conversion shown for your time zone.
2. Choose daily or weekly and 1–30 future proposals. Check the current employee, task, verification command and limits. The cadence stays fixed in UTC across daylight saving changes.
3. Choose **Schedule proposals**. When due, Swarm inspects the current repository branch and prepares a fresh plan. Review its base, assignee, limits and checks. Select a reviewer again if required. No implementation or review starts without a new approval.
4. Choose **Stop future proposals** to turn off the schedule. This leaves any run already prepared or started in place. Use the usual cancel or pause controls for that run.

The coordinator checks every 30 seconds while running. It waits for the current delivery, local application and any company, employee or assigned computer pause to clear. A late start prepares a single proposal for missed dates and then uses the next future slot. One delivered run is required before another proposal. Repeated checks and restarts cannot issue the same proposal twice. A manual revision, cancellation, budget change or ineligible assignment ends the schedule. Review the reason in Tools and create a new schedule when ready.

If a storage error interrupts one proposal, its transaction rolls back. The coordinator continues checking other due rooms and retries the affected room on a later check. The desktop also checks expired leases independently in each package. The server log reports the number of failed project checks. Check storage availability before changing schedules.

The schedule lives in this workspace. Activity stays with the project. Moving a project package to another installation does not enable future proposals there. Scheduling currently supports direct work on a daily or weekly cadence. Event triggers and unattended approvals are unavailable.
