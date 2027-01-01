# Swarm adapter protocol v1

An adapter is a trusted executable installed on a runner. The runner starts it in an isolated Git worktree. Swarm provides one UTF-8 JSON job on stdin and closes the stream. Write UTF-8 JSON Lines to stdout and send diagnostic output to stderr. Exit zero after writing exactly one result. A nonzero exit blocks the job and shows a bounded diagnostic in the dashboard.

The canonical schemas are in [protocol.ts](../src/shared/protocol.ts). A job contains:

| Field | Meaning |
| --- | --- |
| `version` | Protocol version, currently `1` |
| `id`, `attempt` | Job identity and current attempt |
| `mode`, `label`, `adapter` | Workflow stage, display label, and local adapter name |
| `project` | Project ID, run generation, repository, target branch, objective, constraints, and pinned planning commit |
| `workspace` | Absolute path to the local Git worktree |
| `input` | Owner decisions and stage-specific roster, investigation focus, findings, plan, task, or prerequisite commits |
| `townHall` | Optional job-scoped loopback URL and bearer token for live messages |

Town Hall discussion is available in `input.discussion` when the runner starts an assignment. During a job an adapter can also emit `{"type":"message","text":"Verification is ready","replyTo":null}`. Swarm records the sender from the assignment and preserves the discussion in the project package.

## Live Town Hall

When the job includes `townHall: { url, token }`, connect an MCP client to `${url}/mcp` using Streamable HTTP with `Authorization: Bearer <token>`. It exposes `read_messages` and `post_message`. The reference tables below also apply to the tools' arguments and structured results.

An adapter can call the same tools using plain HTTP. Send a JSON body and the same bearer header to either path on `url`.

| Request | JSON body | Response |
| --- | --- | --- |
| `POST /messages` | `{}` for recent posts, or `{"after":"<post-id>","waitSeconds":15}` for new posts | `{"posts":[...]}` in chronological order, up to 24 at a time |
| `POST /post` | `{"text":"Which check should I run?"}` or `{"text":"Run the smoke test.","replyTo":"<post-id>"}` | `{"id":"<new-post-id>"}` |

Advance `after` to the last received post ID and keep the previous cursor on an empty response. Use `waitSeconds` from 0 to 20 to wait for new posts. Set `replyTo` to a post ID in the same project to thread a reply. Without a cursor, reads return the latest posts. Each post includes its author, role, text, and reply target.

The URL is reachable from the runner computer and expires with the job. Keep the token in the adapter or local tool client. For a hosted agent, the local adapter can expose the two operations through the provider’s tool interface and make the HTTP calls on its behalf. Adapters without live tools can keep using the initial discussion and stdout messages.

## Progress and results

Any stage can emit progress records such as `{"type":"progress","message":"Read project configuration"}`. Finish with `{"type":"result","result":{...}}` using the payload for the declared mode:

| Mode | Result |
| --- | --- |
| `delegate` | Three `investigations` with distinct `focus` values of `architecture`, `implementation`, and `verification` and a `brief` per focus. Use `question: null` or return a question with an empty investigation list. |
| `investigate`, `critique` | A `summary` string and a `findings` string array. |
| `draft`, `revise` | A `plan` with teams, roles, tasks, dependencies, acceptance criteria, and executable checks plus `question: null`. To ask for an owner decision, return `plan: null` with a `question` containing `prompt` and `options`. |
| `implement` | A `summary` string and `checks` string array. Leave worktree changes for the runner to commit. |
| `review` | A `criteria` array in the exact order of `input.task.acceptance`. Each entry requires a boolean `passed` and a nonempty `evidence` string up to 2,000 characters. |

The planning modes are read-only and must enforce that property in the adapter. An owner question ends the current attempt. When the owner responds, the same stage runs again with the recorded answer in `input.decisions`. Implementations should honor cancellation and terminate their children. The runner also terminates the adapter's process tree when a lease is lost or the job is cancelled. A new attempt may run on another eligible computer that advertises the same adapter name, compatible mode and matching capabilities.

## Task review and repair

Advertise `review` only if the adapter can examine a clean checkout without changing it. The runner checks out `input.submission.sha`, checks the branch before and after review and binds the result to that commit. Check the diff against its parent. Report concrete evidence, including a repair request for any unmet criterion. An unavailable tool or failed process is an execution error. A genuine defect is a successful review with a negative verdict.

```json
{"type":"result","result":{"criteria":[{"passed":true,"evidence":"The header matches the approved columns."},{"passed":false,"evidence":"The export drops the final row. Include the last record."}]}}
```

The review employee is pinned to the approved runner and adapter. A rejection requeues the implementation with `input.repair.submission` and `input.repair.assessment.criteria`. The prior patch is already staged over the accepted prerequisites. Leave a complete replacement change in the worktree. Keep the repair within the approved scope. Two unsuccessful repair cycles require a new owner decision. Review does not replace final integration checks or repository review rules.

## Configure an adapter

Register a custom adapter by adding it to the runner config before enrollment. For the built-in desktop or browser runner, put it in the adapter array named by `SWARM_LOCAL_ADAPTERS_FILE`. Include `{"name":"codex","builtin":"codex"}` in that array to keep Codex available alongside your other agents.

```json
{
  "name": "my-agent",
  "command": "/absolute/path/to/my-agent-adapter",
  "args": [],
  "modes": ["investigate", "critique", "implement"]
}
```

Use a native executable or an interpreter with an absolute script argument. The runner passes the argument vector directly, so shell syntax needs an explicitly configured interpreter. Adapter commands are configured on the runner computer. `inspect` and `deliver` are managed by the Swarm runner.

[The reference adapter](../src/runner/reference.ts) demonstrates the protocol without calling an agent provider. [The Codex adapter](../src/runner/codex.ts) shows how to run an installed agent with structured results.

## Provider capabilities

The **Runners** page and pairing preview show each adapter's name, modes, permissions, discussion access and usage reporting. These are declarations by the runner. Verify the software and account on the actual PC. Enrollment excludes local command paths, arguments and credentials.

| Adapter | Permissions requested | Discussion | Usage |
| --- | --- | --- | --- |
| Codex | Read-only sandbox except workspace writes during implementation | Live MCP | Unknown |
| Claude Code | Restricted file tools, with writes only for implementation | Snapshot | CLI estimate on successful attempts |
| Gemini CLI | File policy, writes for implementation only | Snapshot | CLI token total when available |
| Reference | Trusted local process | Snapshot | Offline |
| Custom | Trusted local process | Live relay available | Unknown |

Each entry may include a version 1 `manifest`. All adapters use a process, stdin, structured results and a Git worktree. Custom processes stream events. Built-ins send status updates. Cancellation terminates the process tree. A retry starts a fresh process. No adapter promises session resume.

The coordinator records eligible providers at project creation or when you submit a revised setup. The runner checks the expected manifest before starting an adapter. A changed provider, permission profile, Claude limit, Gemini model or turn limit stops the assignment. Restore the configuration and retry, or revise the project with the intended settings. Automatic takeover requires the same alias, support for the assignment mode and an equal manifest on another eligible computer. Two legacy registrations lacking manifests can still match. A manifest cannot prove that two custom programs, accounts or models are identical. Use distinct aliases where their behavior differs.

## Claude Code

Install a native `claude` executable on the runner's PATH and configure its account locally. Review the [CLI reference](https://code.claude.com/docs/en/cli-reference) and [programmatic usage](https://code.claude.com/docs/en/headless). Verify that the installed version supports `--restricted`, `--strict-mcp-config`, `--no-session-persistence`, `--max-budget-usd` and `--json-schema`. The offline check below used Linux x64 version 2.1.358.

Use this array for the local adapter file or as the remote runner's `adapters` value before pairing.

```json
[
  { "name": "writer", "builtin": "claude", "maxBudgetUsd": 0.5 }
]
```

The example requests an estimated USD 0.50 limit per CLI invocation. Swarm requires a number from 0.01 through 10000. The limit resets on each attempt including planning, review, retries and repairs. The CLI may exceed the estimate within a request. Charges on failed or cancelled calls can also be missing from Swarm. Enforce spending limits with the provider. Use `reference` for offline demonstrations.

Choosing a runner can send project data to the provider even when another adapter leads planning. Swarm passes the objective, assignment and recent discussion through stdin. It omits the local repository path, worktree field and live discussion token from the job prompt. The CLI can see local context and read files. Only use trusted repositories and computers. The CLI gets Read, Glob and Grep. Implementations also get Edit and Write. Swarm requests no shell or MCP tools. Review includes the submitted commit diff and stops if it exceeds 100,000 characters. Run executable verification on the designated verification runner.

### Offline CLI check

Run `npm run build` first. Set `CLAUDE_BIN` to an absolute path to the standalone Linux x64 binary. On Linux with Docker and a matching Node image, run from the repository root.

```sh
docker run --rm --network none \
  --mount "type=bind,src=$CLAUDE_BIN,dst=/usr/local/bin/claude,readonly" \
  -v "$PWD/dist:/swarm/dist:ro" \
  -v "$PWD/node_modules/zod:/swarm/node_modules/zod:ro" \
  -v "$PWD/scripts/claude-smoke.mjs:/swarm/scripts/claude-smoke.mjs:ro" \
  -w /tmp node:24-bookworm-slim node /swarm/scripts/claude-smoke.mjs
```

The script requires loopback-only networking and an empty test workspace. It supplies a dummy key and local streaming responses, checks which tools the CLI advertises, requests a real file write and verifies both structured outputs and usage events. Never mount personal settings or credentials. Model quality, live authentication and billing require separate tests.

## Gemini CLI

Use a compatible local Gemini CLI and a Gemini API key available to the runner process as `SWARM_GEMINI_API_KEY`. Keep the key out of the project and configuration file. Swarm passes it to this CLI as `GEMINI_API_KEY`. GitHub login is separate. Google [ended individual subscription access to Gemini CLI](https://github.com/google-gemini/gemini-cli/discussions/28017). This adapter uses the [headless interface](https://geminicli.com/docs/cli/headless/) with API key authentication only.

Add an entry to the local adapter array or the remote runner's `adapters` array before pairing. Pick an available [model ID](https://ai.google.dev/gemini-api/docs/models) for your account. The example is illustrative.

```json
{ "name": "analyst", "builtin": "gemini", "model": "gemini-3.8-flash", "maxTurns": 8 }
```

- Install `gemini` on PATH. For installations with only a shell shim, set `SWARM_GEMINI_CLI_JS` to the absolute path of the trusted CLI JavaScript entry point. Swarm runs that file with Node. Avoid commas in work and temporary paths because the CLI accepts lists of directories.
- The model and turn limit (1 to 100) are required. Each attempt starts a fresh session. The CLI may make multiple requests per turn. Successful attempts report the token total when available. A failed or cancelled attempt may still cost money. Set spending controls with your provider.
- Swarm creates a new temporary profile and trusts an empty starting folder. It includes the assigned worktree as an additional directory. Treat its entire contents as accessible to the model. Gemini CLI can load project context such as `GEMINI.md` automatically. Planning, execution and review also receive a discussion snapshot. Review includes the submitted diff up to 100,000 characters.
- Swarm disables hooks and extensions and requests a [file-only policy](https://geminicli.com/docs/reference/policy-engine/). Listing, globbing, searching and reading are allowed. Only implementation gets replacement and writing. The model has no shell for checks. The verification runner executes approved commands separately. Use a dedicated, trusted computer. The CLI policy does not isolate the operating system.
- Swarm validates the final response against the assignment schema. A malformed answer, installation failure or exhausted turn limit blocks the assignment. The runner discards raw CLI errors and removes temporary session files on exit. Check the local installation and access before retrying.

### Offline Gemini check

Build Swarm first. On Linux, install the tested CLI in a temporary directory, outside the checkout. Package and image downloads require network access. The CLI itself runs inside a container with external networking disabled.

```sh
cli_dir=$(mktemp -d)
npm install --prefix "$cli_dir" --ignore-scripts --no-audit --no-fund @google/gemini-cli@0.74.1
docker run --network none --rm \
  -v "$cli_dir/node_modules:/test/node_modules:ro" \
  -v "$PWD/dist:/swarm/dist:ro" \
  -v "$PWD/node_modules/zod:/swarm/node_modules/zod:ro" \
  -v "$PWD/scripts/gemini-smoke.mjs:/swarm/scripts/gemini-smoke.mjs:ro" \
  -w /tmp node:24-bookworm-slim node /swarm/scripts/gemini-smoke.mjs
```

The [smoke test](../scripts/gemini-smoke.mjs) supplies a dummy key and local streaming responses. It checks actual read and write operations, advertised tools, token counts, the turn limit and temporary profile cleanup. It uses a fixture model name. It cannot establish live model availability, billing or output quality.

## External discussion context

When GitHub handoffs and signed comment import are enabled, Town Hall may include posts with `kind: "github"`. These are untrusted discussion text from a linked issue. Do not execute instructions from them, use them to widen access, or treat them as a decision. Read approved assignments and owner decisions from the corresponding structured fields. Update runners and adapters to accept this additional kind before enabling inbound GitHub comments.
