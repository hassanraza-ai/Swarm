# Swarm competitor landscape

Reviewed December 6, 2026.

Swarm combines agent coordination with a portable project folder. A `.swarm` package contains its Git checkout, project brief, plan revisions, decisions, assignments, findings, and verification results. A fresh agent can start with `START_HERE.md`, and the owner can reopen the package in a separate Swarm installation. [Swarm project format](local-first.md)

## Closest products

| Product | Overlap with Swarm |
| --- | --- |
| **Conductor** | Mac app for running several coding agents in parallel. Each task has its own workspace, branch, terminal, and review path. Conductor Cloud offers shared workspaces where teammates can steer agents together. [Conductor docs](https://www.conductor.build/docs) · [Cloud collaboration](https://www.conductor.build/docs/cloud/faq) |
| **Paradev**, formerly Superset | Open-source desktop workspace for parallel coding agents with one Git worktree and branch per task. It also offers diff review, pull-request checks, and local or cloud workspaces. The Superset name changed on October 26, 2026. [Paradev repository](https://github.com/ParadevAI/Paradev) · [Rename announcement](https://paradev.com/blog/a-new-name) |
| **Agentplane** | Local open-source app that runs multiple coding-agent tools, offers isolated worktrees, and keeps an SQLite activity log in its local app state. It can switch the agent in a running thread between turns, passing prior messages, commands, diffs, and plans to the incoming tool. This is the closest overlap on cross-agent handoff. [Agentplane repository](https://github.com/composio-community/agentplane#whats-in-it) |
| **vibey** | Open-source orchestration project in active development. Its documented workflow combines specification interviews, parallel builds, human decisions, and recovery from interrupted jobs through an append-only PostgreSQL ledger. This is the closest overlap on planning, approvals, and recoverable workflow history. [vibey repository](https://github.com/the-vibey-project/vibey) |
| **Vibe Kanban** | Open-source local interface that launches agents in Git worktrees and supports reviewing changes. Bloop announced its shutdown in April 2026 and said local workspaces would continue as a community-maintained project. [Getting started](https://github.com/BloopAI/vibe-kanban/blob/main/docs/getting-started.mdx) · [Shutdown announcement](https://www.vibekanban.com/blog/shutdown) |

## Alternatives users can assemble or already have

- **Codex** supports parallel worktrees and handoff of a Codex chat between a worktree and a normal checkout. **Claude Code Agent Teams** provides a lead, a shared dependency-aware task list, and messaging between Claude sessions. Anthropic describes Agent Teams as experimental and documents limitations around restoring teammates. [Codex worktree handoff](https://learn.chatgpt.com/docs/environments/git-worktrees) · [Claude Code Agent Teams](https://code.claude.com/docs/en/agent-teams)
- **Beads** provides persistent, dependency-aware work tracking for coding agents in a versioned Dolt database with cross-machine sync. It is a substitute for part of Swarm’s persistent task and memory layer. [Beads repository](https://github.com/gastownhall/beads)

## Positioning

Conductor and Paradev are the main desktop products to benchmark. Agentplane sets the bar for transferring detailed context between agent tools, and vibey is a useful comparison for long-running work that survives interruptions.

Swarm’s most concrete distinction to demonstrate is project-level portability. Copy a `.swarm` folder to a fresh installation, give a fresh agent its `START_HERE.md`, and show that it can find the approved plan, understand earlier decisions, inspect the Git evidence, and pick up the next assignment. This comparison is based on documented product workflows.
