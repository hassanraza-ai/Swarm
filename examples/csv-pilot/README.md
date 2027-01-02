# Rehearse the first Swarm delivery

Use the same [starter reports page](starter/index.html) for a one-machine walkthrough and a private two-computer pilot. The three rows contain fake data. The export includes visible cells only, keeps quoted and multiline values, preserves empty cells, and prefixes formula-like values with an apostrophe. The page uses the HTML hidden attribute for column visibility.

## Run without GitHub or a model account

From the Swarm checkout with Git and Node.js 22.13 or newer, choose a new output directory outside the checkout.

```sh
npm ci
npm run build
node examples/csv-pilot/rehearse.mjs ../swarm-pilot
```

Open `../swarm-pilot/delivered/index.html` and choose **Export CSV**. The file should be called `reports.csv`. Expect columns Project, Lead and Tasks in that order and no internal ID. The second project spans two lines within one cell. A CSV parser will show four records including the header.

The script creates a separate workspace and Git repository. It uses the scheduler, isolated worktrees, a process adapter, two employees, review and local delivery. It automatically answers the column question and approves the single predefined task in that workspace only. Review compares the submitted file against the known solution and tests a separate copy. The publisher independently runs `node verify.cjs`. The original branch stays unchanged. The last line prints a closed project you can inspect in the desktop app. Reuse is refused, so choose another directory to repeat.

With Python Playwright and Chromium installed, check a keyboard download at both phone and desktop widths. Set `CHROMIUM` to your browser executable if needed.

```sh
python3 examples/csv-pilot/download.py ../swarm-pilot/delivered/index.html
```

## Separate computers and real GitHub

Use only a private pilot authorized by the owner. This run publishes Git branches, a PR, issues and comments. Keep all access codes, private keys and tokens out of the reports. Use trusted machines and a disposable environment with no production data. Do not merge the PR during the test.

1. Set up the [shared coordinator](../../docs/setup.md#self-host-swarm-with-postgresql), [GitHub sign-in](../../docs/setup.md#sign-in-with-github), [private handoffs and replies](../../docs/setup.md#private-github-task-handoffs) and a separate private source repository. Confirm the private source supports draft PRs. Commit only the **contents** of `starter/` at its root on `main`. Verify there are exactly three files and `node verify.cjs` fails before implementation.
2. Use the same Swarm build on PC A and PC B on separate networks. Sign in to the shared workspace on both and follow [Prepare both computers](#prepare-both-computers). PC A needs permission to push task branches. PC B needs permission to create the integration branch and draft PR.
3. [Pair a phone](../../docs/mobile.md#connect-the-native-android-or-ios-client) and hire a developer and a separate reviewer. Create a managed project using both runners. Choose PC A as lead and PC B as publisher. Use the exact objective **Add CSV export to the reports page** without punctuation. Set 16 attempts and two minutes per attempt. These deterministic adapters call no model.
4. From the phone, answer **Visible columns only** in Swarm. Check both PCs show one decision. Review the single task and the one command `node verify.cjs`. Confirm the developer on A, reviewer on B and private handoff destination. Pause B before approving to hold the review, or stop its runner after planning if paused computers are unavailable for approval.
5. Wait for the submission comment. From GitHub on the phone post a short observation on the task issue. Check it arrives once in Town Hall. Redeliver that same webhook once from the pilot app and restart the coordinator during the handoff. Verify the observation still appears once. A GitHub comment supplies context and cannot authorize the task or replace the owner decision.
6. Resume B and inspect the reviewed SHA, acceptance comment and verified draft PR. Compare the target and head with the recorded delivery and check that only `export.js` changed. Run the download check against a trusted checkout of the PR head. Confirm one accepted result and one PR.
7. Revoke the phone while disconnected, then reconnect and check the old session cannot act. Revoke a runner before its next assignment and check it cannot claim. Pause all rooms, check active work has stopped and inspect any outstanding GitHub writes. Repeat with a fresh room on the other mobile OS. Follow the full [phone checklist](../../docs/mobile.md) for native links and permissions.

### Prepare both computers

Install Git, Node.js 22.13+ and the GitHub CLI. Sign in with the intended GitHub account on each PC and check Git access. From each trusted Swarm checkout run the following commands with your own private source URL. The source repository and private coordination repository are separate.

```sh
npm ci
npm run build
node examples/csv-pilot/check-source.mjs https://github.com/OWNER/REPO
```

Compare the two printed commit IDs. Stop if they differ. The check asks GitHub for repository metadata and the current commit on main. It compares that commit with a shallow Git fetch in a temporary bare repository and checks every file against the trusted starter. It rejects a public, archived, disabled, renamed or read-only repository. It makes no remote writes and does not execute the fetched files. This snapshot cannot guarantee later permissions, branch rules or draft support.

On **PC A** generate the builder configuration. Substitute your coordinator origin.

```sh
node examples/csv-pilot/configure.mjs builder https://hq.example.com .runner/pilot.json
```

On **PC B** generate the reviewer and publisher configuration.

```sh
node examples/csv-pilot/configure.mjs reviewer https://hq.example.com .runner/pilot.json
```

Check the local JSON on each machine. The two files use the same name on separate PCs. A plans and implements, B reviews and publishes. Both pin the local Node executable and the adapter in this checkout. Choose a fresh path for a new enrollment and keep its credential file private. Run these commands on each PC, approving the corresponding code and capabilities in [Runners](../../docs/setup.md#pair-from-a-second-pc) between commands.

```sh
node dist/runner/index.js pair .runner/pilot.json
node dist/runner/index.js start .runner/pilot.json
```

Restrict these adapters to this exercise. For a real provider test, use a new source copy and separate registrations with approved providers and budgets. Give the providers the starter contract. The offline reviewer only recognizes this example’s solution.

### Automated two-runner check

After building, point `SWARM_TEST_DATABASE_URL` at an isolated PostgreSQL test instance on Linux or macOS. Run `node --import tsx --test tests/csv-shared.test.ts`. A missing database skips the check.

The test pairs two CLI processes over loopback, submits one owner decision through a simulated Android client and restarts the HTTP service and database pool with a review waiting. It replays a signed comment, reconciles a lost submission response, checks one accepted Git tree and one draft, and rejects revoked credentials. Git uses a file-only remote. GitHub API responses, issue writes and the PR are fixtures. This test never connects physical devices or authorizes a live pilot.

## Record evidence privately

| Observation | Record |
| --- | --- |
| Environment | Commit, coordinator build, OS, anonymized device and repository IDs, network separation, permission prompts |
| First use | Independent operator, minutes to first assignment, seconds to locate blocker and decision |
| Recovery | Approval revision, elapsed handoff times, restart point, one imported reply after replay, number of issues and submission and acceptance comments |
| Delivery | Accepted task SHA, reviewed SHA, target SHA, PR head SHA, PR count, check result and CSV result |
| Control | Phone OS, stale request rejected, revoked runner denied, all work stopped, any remaining external requests |

Label single-machine, hosted VM and hardware results separately. A scripted answer and known solution do not establish usability, independent model quality or device performance.
