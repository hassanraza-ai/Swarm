# Recover a shared Swarm coordinator

Use this procedure for PostgreSQL. For a desktop project, use the [local package guide](recovery.md) instead. Keep separate companies on separate private deployments, each with its own database, host, application credentials, backup destination and owner configuration. The company dashboard can see the entire database.

## Capture the backup

1. Pause the whole company, including any room left running by exception. Wait for active leases and GitHub publications to settle. Record the application revision, PostgreSQL version, last accepted commits, open issue and PR numbers and approximate time of the last confirmed activity.
2. Stop all coordinators, runners and webhook delivery for this deployment. Preserve the corresponding Git repositories and any unpushed work separately. A database snapshot cannot recover unpushed branches or undo an external action.
3. Use a private directory on an encrypted volume with access limited to recovery operators. For the default Compose deployment, from the checkout that owns that deployment, run the following in a Unix shell. Choose a new directory each time.

```sh
set -eu
umask 077
mkdir backup
docker compose exec -T postgres pg_dump -U swarm -d swarm -Fc --no-owner --no-acl > backup/swarm.dump
docker compose exec -T postgres pg_restore --list < backup/swarm.dump > backup/contents.txt
```

4. Record a checksum and protect it separately. Keep the dump encrypted in transit and at rest. It includes private work, histories, access records, wiki content and credential hashes. Store the configuration and recovery credentials separately. Run a test restore before relying on the backup. For an ordinary backup, restart the original service and check the pause before allowing new work.

## Restore a trusted copy offline

Restore only a trusted, verified backup into an empty, isolated PostgreSQL cluster. No application, other clients, external integrations or incoming traffic should reach it. Never restore over the source. Keep the original available for rollback. Before a cutover, ensure only one copy can ever send work to runners or GitHub.

Build the intended Swarm revision with `npm ci` and `npm run build`. The example assumes an isolated recovery host with PostgreSQL tools, a local PostgreSQL 17 service on port 55432 and a dedicated recovery role with permission to create a database. Use your private connection settings and a protected password file. Check the host, port, account and backup checksum first.

```sh
set -eu
unset DATABASE_URL
export PGHOST=127.0.0.1 PGPORT=55432 PGUSER=swarm PGDATABASE=swarm_restore_drill
createdb "$PGDATABASE"
pg_restore --exit-on-error --no-owner --no-acl -d "$PGDATABASE" backup/swarm.dump
node dist/server/seal-restore.js --seal-offline swarm_restore_drill
```

The [offline command](../src/server/seal-restore.ts) works on a restored database named `swarm_restore_<suffix>` with the default public schema. It checks the connected database and other clients before migrating and again before sealing. Keep network isolation in place throughout. The client check alone cannot prevent a concurrent connection.

- A successful seal prints counts and `"paused":true`. It removes any room exception, expires sign-ins, phone and computer pairings, revokes runner access, clears wiki grants and stops active schedules.
- Queued and running attempts become failed. Affected current runs are blocked with a new history entry. Existing evidence and posted receipts remain. Pending publications require verification, even if they were queued when the snapshot was made.
- If the command fails, keep the database offline. Schema migrations can have committed separately. The seal changes roll back together on a transaction failure. Inspect the target, fix the cause and retry offline. If the outcome is uncertain, restore again into another empty database.

## Verify and resume

1. Keep all other copies offline during a cutover. Set a fresh owner password or verify the numeric GitHub owner ID. Review viewer IDs individually. Rotate external secrets as appropriate. The command does not change passwords, OAuth or GitHub App settings, or credentials held on other computers.
2. Start a single coordinator privately with the restored database and no GitHub mailbox or webhook credentials. For example, use the above PG settings, a new owner password supplied privately, `SWARM_STORAGE=postgres` and the default loopback host. Check the company is fully paused, old tokens fail and rooms, approvals, history and runbooks match the backup.
3. Check differences since the backup against actual remote issues, PRs, branches and any unpushed work. Reconnect the original private repository only after verifying its IDs and access. A company pause holds dispatch and publication. It does not stop incoming comment sync. For each uncertain receipt use **Check for receipt** before considering a retry. Avoid resending anything already accepted.
4. Enroll computers and phones again, revise affected assignments and review any schedules or sharing permissions before granting them again. Resume deliberately. Test a small job, its receipt and a new backup. Record any gap between the snapshot and the last external action. If verification fails, keep the replacement offline while deciding how to reconcile with the original.

## Repeat the local drill

With Docker, Node and a built checkout, run `node scripts/coordinator-drill.mjs`. The [drill](../scripts/coordinator-drill.mjs) creates three temporary PostgreSQL 17 containers on loopback and uses synthetic identities. It tests isolated application instances, a real dump and restore, interrupted work, refusal with active clients, rollback on a failed seal, history comparison and a fresh lease after an explicit resume. It uses no live GitHub account or provider.

For an upgrade, pass the absolute path to the **dist** directory of a trusted earlier build in its own checkout, for example `node scripts/coordinator-drill.mjs /path/to/earlier/Swarm/dist`. This loads and runs that build's server code to create the first workspace before applying current migrations. The ordinary CI run repeats the current migration. Neither test covers hosted networking, physical clients or off-site backup access.
