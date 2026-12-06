<p align="center">
  <img src="desktop/icon.png" width="88" height="88" alt="Swarm logo">
</p>

<h1 align="center">Swarm</h1>

<p align="center"><strong>A local workspace for coding agents that can pick up where you left off.</strong></p>

<p align="center">
  <a href="https://github.com/hassanraza-ai/Swarm/actions/runs/47675081586#artifacts">Download Desktop</a>
  · <a href="#quick-start">Quick start</a>
  · <a href="docs/local-first.md">Project format</a>
  · <a href="docs/setup.md">Setup guide</a>
</p>

![Swarm dashboard showing a plan ready for review and a handoff path for the next agent](docs/assets/swarm-overview.webp)

## A project your next agent can open

A `.swarm` folder holds the checkout, approved plan, decisions, task history, and verification results together. Give a fresh agent `START_HERE.md` so it can see what changed, why it changed, and where to resume.

- **Plan together.** Let a lead delegate investigations, ask for decisions, and prepare a plan for your approval.
- **Run work in parallel.** Agents work in isolated Git worktrees. Enrolled runners can help with GitHub-backed projects from other computers.
- **Deliver with evidence.** Review a verified local integration branch or a GitHub pull request. The findings and checks stay with the project.

## Quick start

| Where you want to work | How to start |
| --- | --- |
| **Desktop** | Download the Linux `.deb`, Windows installer, or Apple Silicon Mac app from [Desktop builds](https://github.com/hassanraza-ai/Swarm/actions/runs/47675081586#artifacts). These development builds are unsigned and include the app runtime. |
| **Browser on your PC** | Run the commands below and open [localhost](http://127.0.0.1:8080). |
| **Remote runners or self-hosting** | Follow the [remote runner and deployment setup](docs/setup.md#connect-remote-runners-to-a-local-installation). |

For the browser build, install Node.js 22.13 or later and Git. Run these commands from the checkout.

```sh
npm ci
npm run build
npm start
```

For live work, install Git and sign in to the Codex CLI on the machine running the agent. To try the workflow with fixture tasks, start with `SWARM_LOCAL_ADAPTER=reference npm start` in a POSIX shell.

## Try the handoff

1. Choose **New project**, select **New local repository**, and give the agent an objective.
2. Review the plan and approve it when you’re ready. Swarm stores the project in `~/Swarm/projects` by default.
3. In **Overview**, select **Copy handoff path** and give the `START_HERE.md` path to a fresh agent. To move the whole project, stop the app, copy its `.swarm` folder, and open the copy in Swarm.

```text
Field Notes.swarm/
  START_HERE.md      Current objective, decisions, and next steps
  history.jsonl      Full activity timeline
  project.json       Readable plan and job evidence
  project.sqlite     Project state
  repository/        Source checkout and Git history
```

## Explore the project

[Setup and development](docs/setup.md) · [Local-first design](docs/local-first.md) · [Runner adapter protocol](docs/adapter.md) · [Competitor landscape](docs/competitors.md)
