# Swarm local-first development plan

Each project starts as a `.swarm` folder. The local Swarm app owns its history and workspace. The dashboard opens projects as tabs, and agents can start from the handoff file with ordinary filesystem tools. The same planning and execution workflow can delegate GitHub-backed work to enrolled runners on other computers.

## Project format

| Path | Contents |
| --- | --- |
| `swarm.json` | Format version and stable project ID |
| `project.sqlite` | Authoritative project brief, plan revisions, decisions, jobs, and activity |
| `START_HERE.md` | Current objective, decisions, assignments, and where to resume |
| `project.json` | Readable project state, job inputs, findings, and results |
| `town-hall.jsonl` | Complete project discussion and agent updates |
| `history.jsonl` | Complete ordered activity history |
| `repository/` | Project source checkout and Git history |

Swarm updates the readable files after project changes and regenerates them when a package opens. Use those files to read context. Submit decisions, approvals, and jobs through the dashboard or runner interface. The app stores enrollment credentials and sessions in its local catalog outside the package.

## Town Hall

Each project opens in Town Hall. The owner and agents can post updates and reply to messages. Swarm publishes agent findings and completed work with the role that produced them. New assignments include recent replies and updates. The full discussion stays in the package and the handoff file links to it.

Use **Team** to see who owns each assignment and **Tools** to access the handoff, discussion archive, Git checkout, and runner settings. The **Plan** and **Tasks** tabs still handle approval and execution.

## Local workflow

1. Create a package from an empty local Git repository, an existing committed local checkout, or a GitHub branch.
2. Record the source revision. Run the existing planning, critique, and approval workflow through the built-in runner and configured agent adapter.
3. Keep each task in a separate worktree. For local projects, verify the combined result and record a local integration branch. The owner can apply the verified commit to the checkout and plan another run in the same package.
4. Open a saved package after a restart or on another PC. The new app reads the package history and uses its own local runner credentials. Open the package only in the app responsible for that live project. Use enrolled runners to contribute from other computers.

## Desktop and browser

Use one project format, one local service, and one dashboard. The desktop distribution provides a window, a native project picker, project-folder launch, and installers. The browser can open the same local workspace. Future hosted access can add remote project management on top of the existing runner protocol.

## Remote collaboration

A GitHub-backed package can assign agents to enrolled runners. The local app remains responsible for plans, leases, approvals, and the activity history. The runners exchange work and results over HTTPS, and the designated publisher opens one verified pull request. The local app fetches recorded planning and delivery commits into the package checkout as they become available and retries when the package is reopened. The self-hosted PostgreSQL deployment remains available for existing installations.

## Acceptance

- Complete a local project without PostgreSQL, Docker, or a GitHub connection.
- Copy a closed project to a fresh installation during planning. Continue with another runner identity credential, approve the saved plan, apply a verified result, and begin another run with its history intact.
- Confirm an agent can read a brief, decisions, dependencies, findings, source, and delivery evidence from the package.
- Exercise remote runners and GitHub delivery independently of the local package handoff.
