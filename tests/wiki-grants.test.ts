import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { manifest } from '../src/runner/config.js';
import { instructionsFor } from '../src/runner/provider.js';
import { savePolicy } from '../src/server/employee-access.js';
import { hire } from '../src/server/employees.js';
import { changePage } from '../src/server/knowledge.js';
import { LocalStore, localRunnerId } from '../src/server/local-store.js';
import { changeSharing, readSharing, sharingChange } from '../src/server/wiki-grants.js';
import * as workflow from '../src/server/workflow.js';
import { standardPolicy } from '../src/shared/employee-policy.js';
import { adapterJob, jobInput, type Registration } from '../src/shared/protocol.js';

const registration: Registration = { name: 'Lab PC', timed: true, slots: 1, publisher: true,
  adapters: [{ name: 'writer', manifest: manifest({ name: 'writer', builtin: 'reference' }), modes: ['implement'] }] };
const fields = { title: 'Owner guide', source: 'Source marker', body: 'Private page marker',
  expiresAt: new Date(Date.now() + 86400000).toISOString() };

for (const change of ['issued', 'revoked', 'edited', 'deleted', 'expired', 'policy', 'restart', 'retry'] as const) {
  test('one-attempt wiki sharing · ' + change, async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarm-grant-'));
    let store = await LocalStore.open(root);
    try {
      let token = await store.setLocalRunner(registration);
      const employee = await store.transaction('catalog', db => hire(db, { name: 'Jo', title: 'Engineer', managerId: null }));
      const project = await store.createProject({
        name: 'Export CSV', repository: 'local', branch: 'main', objective: 'Verify export', constraints: '',
        runnerIds: [localRunnerId], publisherId: localRunnerId, lead: { runnerId: localRunnerId, adapter: 'writer' },
        limits: { attempts: 4, minutes: 5 }, direct: { employeeId: employee.id, acceptance: ['CSV'], check: { executable: 'npm', args: ['test'] } },
      });
      const inspect = await store.claim(token);
      assert.ok(inspect && inspect.job.mode === 'inspect');
      await store.transaction({ project }, async db => workflow.complete(db, await workflow.identifyRunner(db, token),
        inspect.job.id, inspect.lease, { ok: true, result: { sha: 'a'.repeat(40) } }));
      const view = await store.detail(project);
      const read = () => store.transaction({ project, readOnly: 'with-catalog' }, db => readSharing(db, project, true));
      const write = (input: object) => store.transaction({ project }, db => changeSharing(db, project, true, sharingChange.parse(input)));
      assert.deepEqual((await read()).recipients, []);
      await store.transaction({ project }, db => workflow.approve(db, project, view.revisions[0].id,
        [{ roleId: 'assignee', employeeId: employee.id }]));
      const fail = async () => {
        const item = await store.claim(token);
        assert.ok(item && !item.job.input.knowledge);
        await store.transaction({ project }, async db => workflow.complete(db, await workflow.identifyRunner(db, token),
          item.job.id, item.lease, { ok: false, error: 'Intentional interruption' }));
      };
      if (change === 'retry') await fail();
      const { id } = await store.transaction({ project }, db => changePage(db, project, 'Owner', {
        action: 'create', generation: 1, ...fields }));
      const [{ job, scope, employeeId, attempt }] = (await read()).recipients;
      assert.equal(employeeId, employee.id);
      assert.equal(attempt, change === 'retry' ? 2 : 1);
      const share = { action: 'share', page: id, job, scope, revision: 2, confirm: true };
      await assert.rejects(write({ ...share, revision: 1 }), /verified/);
      await store.transaction({ project }, db => changePage(db, project, 'Owner', { action: 'verify', generation: 1, id, revision: 1 }));
      assert.equal(sharingChange.safeParse({ ...share, confirm: false }).success, false);
      await assert.rejects(write({ ...share, page: randomUUID() }), /verified/);
      const [pending] = (await write(share)).recipients;
      assert.equal(pending.pending?.active, true);
      await assert.rejects(write(share), /changed/);
      if (change === 'revoked') {
        await write({ action: 'revoke', job, scope: pending.scope });
        await assert.rejects(write(share), /changed/);
      } else if (change === 'edited' || change === 'deleted') {
        await store.transaction({ project }, db => changePage(db, project, 'Owner',
          { ...fields, action: change === 'edited' ? 'edit' : 'delete', generation: 1, id, revision: 2 }));
      } else if (change === 'expired') {
        await store.transaction({ project }, db => db.query('UPDATE wiki_pages SET expires_at=$1', [new Date(0).toISOString()]));
      } else if (change === 'policy') {
        await store.transaction('catalog', db => savePolicy(db, employee.id, standardPolicy));
      } else if (change === 'restart') {
        await store.stop();
        store = await LocalStore.open(root);
        token = await store.setLocalRunner(registration);
      } else if (change === 'retry') {
        await store.transaction({ project }, db => workflow.retry(db, project, job, 1));
      } else {
        // Roll back after preparing the payload. The next committed claim still receives the grant.
        await assert.rejects(store.transaction({ project }, async db => {
          const pending = await workflow.claim(db, await workflow.identifyRunner(db, token), 1, undefined, true);
          assert.equal(pending?.job.input.knowledge?.body, fields.body);
          throw new Error('rollback lease');
        }), /rollback lease/);
      }
      const item = await store.claim(token);
      assert.ok(item && item.job.id === job);
      if (change === 'issued' || change === 'retry') {
        const request = adapterJob.parse({ ...item.job, workspace: root });
        const prompt = instructionsFor(request, false);
        assert.match(prompt, /untrusted reference/);
        assert.ok(prompt.includes(fields.body));
        assert.equal(request.input.knowledge?.verifiedBy, 'Owner');
        assert.equal(request.input.knowledge?.revision, 2);
        assert.ok(!('knowledge' in jobInput.parse(request.input)));
      } else assert.equal(item.job.input.knowledge, undefined);
      assert.deepEqual((await read()).recipients, []);
      assert.ok(!JSON.stringify(await store.detail(project)).includes(fields.body));
      for (const file of ['project.json', 'history.jsonl', 'town-hall.jsonl', 'START_HERE.md']) {
        assert.ok(!(await readFile(join(view.project.packagePath!, file), 'utf8')).includes(fields.body));
      }
      await store.transaction({ project }, async db => workflow.complete(db, await workflow.identifyRunner(db, token),
        job, item.lease, { ok: false, error: 'Lost connection' }));
      await store.transaction({ project }, db => workflow.retry(db, project, job, item.job.attempt));
      await fail();
    } finally {
      await store.stop();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
