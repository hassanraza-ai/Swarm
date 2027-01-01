# Recover a portable Swarm project

Use this tool for a trusted local `.swarm` folder, including a local project backed by GitHub. It copies the entire project checkout and SQLite history. Installation settings, the employee directory, enrolled computers and owner sessions live in the separate workspace catalog. A project backup does not restore that catalog or a shared PostgreSQL deployment.

## Save a closed project

1. Let running jobs and GitHub handoffs finish. In **Overview**, copy the handoff path. The parent of `START_HERE.md` is the project folder.
2. Stop Swarm, its runners and any other writers. Never sync a live package. Choose a private backup location outside the project and outside the installation's projects directory. The backup is unencrypted and includes untracked files, local Git configuration, discussion and the project wiki, including proposals, expired pages and search terms. Use protected storage.
3. From the repository root, run `npm ci` and `npm run build` once with the project's supported Node version and Git installed. Run these commands with your own paths. Each destination must be new and its parent must already exist.

```sh
node scripts/recovery.mjs backup "/work/Field Notes.swarm" "/vault/field-notes-01"
node scripts/recovery.mjs verify "/vault/field-notes-01"
```

Keep the backup folder intact, including `receipt.json` and `package/`. Save the reported digest and project ID separately. Compare them when verifying another copy. The digest covers names and file contents, including hidden files and Git objects. It detects copying errors. Anyone with write access to the backup could replace both the package and its receipt.

## Restore and check before resuming

```sh
node scripts/recovery.mjs restore "/vault/field-notes-01" "/work/field-notes-recovery"
```

The command checks the receipt, SQLite integrity, project identity, Git object database, checkout commit and recorded commit references. It repeats the checks on the copy before exposing `/work/field-notes-recovery/project.swarm`. It does not start a runner or contact GitHub.

Compare the printed project ID, Git HEAD, digest and history counts with the backup report. Inspect `START_HERE.md`, `project.json`, `history.jsonl` and `town-hall.jsonl` before opening the new copy. Keep the original and backup untouched. For an upgrade rehearsal use a separate installation with dispatch paused and no external service credentials. Open only the restored copy. Swarm may migrate the database, requeue interrupted local attempts and regenerate readable files when opening.

Check decisions, plan revisions, discussion, completed tasks and delivery evidence. In **Wiki**, search for a known page and include proposals and old pages to check earlier guidance. Review it again if circumstances have changed. Reconcile any later work, GitHub publications or outstanding approvals before authorizing a single installation to resume. Confirm the intended runners and employee assignments are available. Never run two copies of the same project. Swarm refuses a second path for a project ID already open in that installation.

## If a check fails

- **Existing destination** — Choose another new folder. After a power loss, treat any unfinished directory as incomplete.
- **Pending writes or changed files** — Close all writers cleanly, including Git clients. Leave SQLite sidecars and Git lock files in place for normal recovery. Retry with a fresh destination.
- **Missing recorded commit** — For a GitHub project, reopen the original in the authorized installation and allow source archiving to finish. Confirm the repository is accessible, then close Swarm and retry. Preserve the original if history is unavailable.
- **Links or incomplete checkouts** — This tool requires ordinary files and directories and a standalone repository. It rejects symbolic links, special files, shallow checkouts and external Git object stores.
- **Integrity or receipt failure** — Preserve the damaged copy for diagnosis. Verify an earlier independent backup before restoring it.
