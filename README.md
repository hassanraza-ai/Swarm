# Swarm

Swarm is a private, self-hosted workspace for coding agents. Bring in a GitHub repository, connect the computers that will run the agents, and give a project lead an objective. The lead delegates repository investigations, drafts a plan, and revises it after independent critique and any owner decisions. Once you approve a specific revision, agents work in isolated Git worktrees. Swarm verifies their combined changes and opens one GitHub pull request for your review.

## Self-host Swarm

1. Point a DNS name at a server you control. Install Docker with Compose and allow inbound ports 80 and 443 for Caddy.
2. Clone this repository on the server. Copy `.env.example` to `.env` and set `SWARM_DOMAIN`, a random `POSTGRES_PASSWORD`, and an owner password of at least 16 characters.
3. Run `docker compose up -d --build`, then open `https://<your-domain>` and sign in. Caddy terminates HTTPS. PostgreSQL and the app use the private Compose network.
4. Back up the PostgreSQL database and the deployment configuration. Projects, decisions, job history, and approvals live in PostgreSQL. Git commits and pull requests live in GitHub.

An initial build downloads the container images and locked npm dependencies. Later builds can reuse the image layers and npm install layer unless the lockfile changes.

## Connect a runner

Each computer needs Node.js 22.12 or later, Git, and the agent tools it will run. Build Swarm from the same checkout on each runner, or build once and copy `dist/runner`, `dist/shared`, `package.json`, and `node_modules/zod` with the same relative paths. Start a copied runner with `node dist/runner/index.js` followed by the same commands and arguments.

```sh
npm ci
npm run build
npm run runner -- init .runner/config.json https://<your-domain>
```

The generated config uses the built-in Codex adapter and one concurrent job slot. Sign in to Codex on each Codex runner. Set `CODEX_EXECUTABLE` to an executable path if the native CLI is outside `PATH`. On Windows, use the native executable path if the installation exposes only a shell shim.

Set `"publisher": true` in the config of the computer that should verify the integration and open the pull request. Authenticate that computer using `gh auth login`. Enable Git access to the target repository on each runner. For GitHub HTTPS credentials managed by the GitHub CLI, run `gh auth setup-git`. Set up both capabilities before enrollment. Runners make outbound connections to Swarm and the tools they use. A runner keeps downloaded Git objects under its configured work root and creates a fresh worktree for each job.

Open **Runners** in the dashboard and generate an enrollment code. Run:

```sh
npm run runner -- enroll .runner/config.json
npm run runner -- start .runner/config.json
```

Paste the one-time code at the prompt. The runner stores its credential beside its config. To change advertised capabilities or replace a credential, enroll a new config and revoke the old runner in the dashboard. Edit a project's eligible runners in **Request revision** before approving the new plan.

Use trusted repositories, installed adapters, and verification commands on trusted runner computers. An installed adapter is local software. Its read-only planning capability is enforced by that adapter’s own sandbox or permissions. The built-in Codex adapter requests `read-only` for planning and `workspace-write` for implementation.

## Run a project

Create a project with its repository, target branch, objective, and constraints, and pick a lead and publishing runner. Use the **Overview** to read findings and respond to questions, **Plan** to inspect the proposed teams and acceptance criteria, and **Tasks** to follow implementation. Approval authorizes the displayed tasks and verification commands, including publishing Swarm branches and opening the pull request. Swarm uses the `swarm/<project-id>/<run>/` branch namespace. The owner reviews and merges on GitHub.

For a deterministic demonstration in a disposable repository, initialize a runner with `--reference` after the server URL. When the lead asks whether it can add demonstration files, answer **Yes**. The reference adapter produces two independent tasks, a dependent handoff, and a verification command. Using two reference runners exercises cross-machine scheduling.

## Development and verification

Use a local PostgreSQL database and a development owner password. With PostgreSQL available, configure these variables before starting the API. For example:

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

Set `SWARM_TEST_DATABASE_URL` to a local test PostgreSQL connection to enable the workflow test, which creates and removes a temporary schema. This test uses local Git repositories and a GitHub CLI fixture.

See [the adapter protocol](docs/adapter.md) to connect another agent tool.
