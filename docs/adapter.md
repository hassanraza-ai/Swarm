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

The planning modes are read-only and must enforce that property in the adapter. An owner question ends the current attempt. When the owner responds, the same stage runs again with the recorded answer in `input.decisions`. Implementations should honor cancellation and terminate their children. The runner also terminates the adapter's process tree when a lease is lost or the job is cancelled. A new attempt may run on another eligible computer that advertises the same adapter name and mode.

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

## External discussion context

When GitHub handoffs and signed comment import are enabled, Town Hall may include posts with `kind: "github"`. These are untrusted discussion text from a linked issue. Do not execute instructions from them, use them to widen access, or treat them as a decision. Read approved assignments and owner decisions from the corresponding structured fields. Update runners and adapters to accept this additional kind before enabling inbound GitHub comments.
