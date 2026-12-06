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

Town Hall discussion is available in `input.discussion` when the runner starts an assignment. Each post includes its author, role, text, and reply target. During a job an adapter can emit `{"type":"message","text":"Verification is ready","replyTo":null}`. Set `replyTo` to a post ID in the same project to thread the update. Swarm records the sender from the assignment and preserves the discussion in the project package.

Any stage can emit progress records such as `{"type":"progress","message":"Read project configuration"}`. Finish with `{"type":"result","result":{...}}` using the payload for the declared mode:

| Mode | Result |
| --- | --- |
| `delegate` | Three `investigations` with distinct `focus` values of `architecture`, `implementation`, and `verification` and a `brief` per focus. Use `question: null` or return a question with an empty investigation list. |
| `investigate`, `critique` | A `summary` string and a `findings` string array. |
| `draft`, `revise` | A `plan` with teams, roles, tasks, dependencies, acceptance criteria, and executable checks plus `question: null`. To ask for an owner decision, return `plan: null` with a `question` containing `prompt` and `options`. |
| `implement` | A `summary` string and `checks` string array. Leave worktree changes for the runner to commit. |

The planning modes are read-only and must enforce that property in the adapter. An owner question ends the current attempt. When the owner responds, the same stage runs again with the recorded answer in `input.decisions`. Implementations should honor cancellation and terminate their children. The runner also terminates the adapter's process tree when a lease is lost or the job is cancelled. A new attempt may run on another eligible computer that advertises the same adapter name and mode.

Register a custom adapter by adding it to the local runner config before enrollment:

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
