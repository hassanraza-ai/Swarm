<h1 align="center">Swarm</h1>

<p align="center">
  <img src="docs/assets/swarm-project-cover.svg" width="1200" alt="Swarm: plan, run and deliver agent work in one portable project.">
</p>

<p align="center"><strong>Manage AI employees across project rooms, from the first question to a verified delivery.</strong></p>

<p align="center">
  <a href="https://github.com/hassanraza-ai/Swarm/actions/workflows/desktop.yml">Desktop builds</a>
  · <a href="docs/swarm-hq.md">HQ roadmap</a>
  · <a href="docs/mobile.md">Android and iOS</a>
  · <a href="#quick-start">Quick start</a>
  · <a href="#try-the-handoff">Try the handoff</a>
  · <a href="docs/setup.md">Setup guide</a>
</p>

Swarm keeps a repository, approved plan, decisions, and test evidence together
in one `.swarm` folder. Hand the folder to a new installation or point a fresh
agent at `START_HERE.md`. The next person or agent can see what changed, why,
and where to resume.

![Headquarters showing four project rooms and five plans waiting for review](docs/assets/hq-floor.png)

## Manage work across rooms

Select a room in **Headquarters** to see its active assignments, blocked tasks and progress. Use **Resume project** to return to its last section or **Open office** to visit the desks. Each zone holds four projects. Use **2D list** to navigate without WebGL. [Phone layout](docs/assets/hq-floor-mobile.png)

![Project room showing three named desks and the selected employee’s board](docs/assets/hq-names.png)

In **Office**, select an employee and choose **Focus desk** or double-click their desk. Rotate the camera with the arrow buttons. Press Escape or choose **Show room** to zoom out. Use the pin beside the active project to keep its tab at the front. Reloading the same browser tab restores your section, camera, desk and board filters for rooms you still have access to. Drafts stay in memory while switching rooms and disappear on reload. Signing out clears saved views. The desk list and team board also work without 3D graphics.

Open **Board** to see tasks from current plans across projects. Filter by employee, optionally including their entire reporting chain. A task opens its current revision, acceptance criteria, dependencies, computer, attempt, implementation evidence and linked GitHub issue. Use **Open desk** to find the assigned role in the 3D office. Share the task URL with another signed-in workspace client. An obsolete revision link cannot select a similarly named task in a new plan.

In **People**, hire employees individually or [build a team from a preset](docs/starter-teams.md) and choose their managers. Assign them to roles during plan review. Pausing an employee holds new claims across projects while their running assignment finishes. Use the project's **Cancel run** action to stop the run. A completed implementation still waits for any required GitHub receipt and final integration checks.

For independent review, choose **Review and start**, select a separate employee and a review computer, then confirm the revision. The task moves to the reviewer's desk until they accept it or request changes. The task panel keeps each verdict and commit. Swarm sends up to two repairs back to the developer before asking you for a new revision.

In **Headquarters**, [pause the company](docs/setup.md#pause-all-rooms) to hold all rooms and interrupt active assignments. In **Overview**, track [agent attempts](docs/setup.md#set-a-run-budget) and approve a higher limit if needed. Reported usage shows coverage and separates provider estimates from unknown costs.

## What the workflow looks like

| Step | What Swarm records | What you control |
| --- | --- | --- |
| **Town Hall** | Live questions, threaded replies, and agent updates by role | Talk with working agents or [hold a meeting](docs/setup.md#hold-a-project-meeting) with a deadline, limited rounds and a follow-up owner. |
| **Plan** | Objective, findings, decisions, and the proposed task plan | Review the plan and decide when work starts. |
| **Run** | Agent assignments and results from isolated Git worktrees | Work locally, or enroll runners for GitHub-backed projects. |
| **Deliver** | Verification findings and a local integration branch or GitHub pull request | Apply or merge the result after reviewing the evidence. |

## Quick start

| Where you want to work | What you need |
| --- | --- |
| **Desktop** | Open [Desktop builds](https://github.com/hassanraza-ai/Swarm/actions/workflows/desktop.yml), select a successful run, and download the artifact for Linux x64, Windows x64, or macOS ARM64. These unsigned development builds include the app runtime. |
| **Phone** | Install the web client from a shared HTTPS workspace or [build and pair the Android or iOS development app](docs/mobile.md). |
| **Browser on your PC** | Install Node.js 22.13+ and Git, then start the local workspace with the commands below. |
| **Remote runners or self-hosting** | Follow the [remote-runner and deployment setup](docs/setup.md#connect-remote-runners-to-a-local-installation). |

Run these commands from the checkout, then open [127.0.0.1:8080](http://127.0.0.1:8080):

```sh
npm ci
npm run build
npm start
```

To use the built-in Codex adapter, install Git and sign in to the Codex CLI on the machine running the agent. Other agent tools can join through the [adapter protocol](docs/adapter.md), with live Town Hall tools available over MCP or HTTP.
To try the workflow with deterministic fixture tasks instead, set
`SWARM_LOCAL_ADAPTER=reference` before starting Swarm. For example, in a POSIX
shell: `SWARM_LOCAL_ADAPTER=reference npm start`.

### Try a complete delivery offline

After building, run `node examples/csv-pilot/rehearse.mjs ../swarm-pilot` with a new destination. Open `../swarm-pilot/delivered/index.html` and choose **Export CSV**. The [reports pilot](examples/csv-pilot/README.md) uses a scripted owner, developer and reviewer. It leaves a closed project you can inspect and makes no GitHub or model requests. The guide also covers a separate private two-PC test.

## Try the handoff

1. Choose **New project**, select **New local repository**, and give the agent an objective.
2. Review and approve the plan. Swarm saves local projects in `~/Swarm/projects` by default.
3. In **Overview**, choose **Copy handoff path** and give `START_HERE.md` to a fresh agent. To move the whole project, stop Swarm and [back up, verify and restore the closed package](docs/recovery.md) in another installation.

```text
Field Notes.swarm/
  START_HERE.md      Current objective, decisions, and next steps
  project.sqlite     Authoritative project state
  project.json       Readable plan and job evidence
  town-hall.jsonl    Full project discussion
  history.jsonl      Ordered activity timeline
  repository/        Source checkout and Git history
```

The receiving installation uses its own runner credentials. See the
[local-first design](docs/local-first.md#project-format) for the complete
format and remote collaboration model.

## Explore the project

[Swarm HQ roadmap](docs/swarm-hq.md) · [Setup and development](docs/setup.md) · [Project format](docs/local-first.md) · [Runner adapter protocol](docs/adapter.md) · [Competitor landscape](docs/competitors.md)
