import { projectResponsibilities, retirement } from './retirement.js';
import type { RetirementChange, Responsibility } from '../shared/retirement.js';
import { Digest } from './digest.js';
import { wikiGrantSchema } from './wiki-grants.js';
import { advanceRoutine, dueProjects, routineSchema } from './routines.js';
import { deliverableSchema } from './deliverables.js';
import { changeRunner, outstanding, previewRunner, revokeRunner, runnerControlSchema, type RunnerChange } from './runner-control.js';
import { allocations, UsageReport } from './usage.js';
import { affectedRooms } from './impact.js';
import type { EmployeeAssignment, RoomImpact } from '../shared/impact.js';
import { historySchema, withCheckpoints } from './history.js';
import { departmentSchema } from './departments.js';
import { templateSchema } from './teams.js';
import { companyBoard } from './board.js';
import { controlSchema, control, countWork, pausedFor, previewControl, type ControlChange } from './control.js';
import { transferSchema } from './transfers.js';
import { knowledgeSchema, runbookSchema } from './knowledge.js';
import { budgetSchema } from './budgets.js';
import { mailboxSchema } from './mailbox.js';
import { pairingSchema } from './pairing.js';
import { loginSchema } from './github-login.js';
import { directory, directorySchema, employeeQueue, manageEmployee, occupied, previewEmployee, staffingSchema } from './employees.js';
import { randomUUID } from 'node:crypto';
import { maintainProjects } from './maintenance.js';
import { LocalActivity } from './activity.js';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { QueryResultRow } from 'pg';
import { z } from 'zod';
import { completionSchemas, id, type ProjectSetup, type Registration, type StaffAction } from '../shared/protocol.js';
import type { ProjectView } from '../shared/views.js';
import { checked } from '../runner/process.js';
import type { Database } from './db.js';
import { HttpError, requireCondition } from './errors.js';
import * as workflow from './workflow.js';
import { meetingSchema } from './meetings.js';
import { backfillDiscussion, townHallSchema } from './town-hall.js';

export function archivesSource(mode: string): mode is 'inspect' | 'implement' | 'review' | 'deliver' {
  return mode === 'inspect' || mode === 'implement' || mode === 'review' || mode === 'deliver';
}

export const localRunnerId = 'b4f9dd11-17c9-49c2-9267-a0cbe1484761';
const manifest = z.object({ format: z.literal('swarm'), version: z.literal(1), id });
const projectSchema = `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY, setup TEXT NOT NULL, phase TEXT NOT NULL,
    generation INTEGER NOT NULL DEFAULT 1, base TEXT, question TEXT,
    question_job TEXT, feedback TEXT, delivery TEXT,
    decisions TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL DEFAULT (now())
  );
  CREATE TABLE jobs (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), generation INTEGER NOT NULL,
    mode TEXT NOT NULL, label TEXT NOT NULL, runner_id TEXT NOT NULL,
    adapter TEXT, task_id TEXT, input TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'queued', attempt INTEGER NOT NULL DEFAULT 0,
    lease_hash TEXT, lease_until TEXT, error TEXT, result TEXT,
    losses INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (now())
  );
  CREATE INDEX jobs_scope ON jobs(project_id, generation, mode);
  CREATE INDEX jobs_runner ON jobs(runner_id, status);
  CREATE TABLE revisions (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), generation INTEGER NOT NULL,
    number INTEGER NOT NULL, plan TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (now()), UNIQUE(project_id, number)
  );
  CREATE TABLE events (
    id INTEGER PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
    generation INTEGER NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (now())
  );
`;
const jsonFields = new Set(['setup', 'registration', 'question', 'delivery', 'decisions', 'input', 'result', 'plan']);
const dateFields = new Set(['deadline', 'created_at', 'updated_at', 'completed_at', 'last_seen', 'lease_until', 'expires_at']);
const boolFields = new Set(['revoked', 'approved', 'paused']);

function connect(path: string, readOnly = false) {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true, readOnly });
  db.exec('PRAGMA busy_timeout=5000');
  db.function('now', () => new Date().toISOString());
  return db;
}

function adapt(db: DatabaseSync): Database {
  return {
    async query<Row extends QueryResultRow>(sql: string, params: unknown[] = []) {
      const statement = db.prepare(sql);
      const bindings = Object.fromEntries(params.map((value, index): [string, SQLInputValue] => [
        '$' + (index + 1), value == null ? null :
          typeof value === 'string' || typeof value === 'number' ? value :
          typeof value === 'boolean' ? Number(value) : JSON.stringify(value),
      ]));
      if (/^\s*SELECT\b|\bRETURNING\b/i.test(sql)) {
        const rows = statement.all(bindings).map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => {
          if (typeof value === 'string' && jsonFields.has(key)) return [key, JSON.parse(value)];
          if (typeof value === 'string' && dateFields.has(key)) return [key, new Date(value)];
          if (boolFields.has(key)) return [key, Boolean(value)];
          return [key, value];
        }))) as Row[];
        return { rows, rowCount: rows.length };
      }
      return { rows: [], rowCount: Number(statement.run(bindings).changes) };
    },
  };
}

type Scope = { project: string; readOnly?: boolean | 'with-catalog' } | { job: string; readOnly?: boolean } | 'catalog';
interface Package { id: string; path: string; lastEvent?: number }

async function atomicWrite(path: string, text: string) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, text, { flag: 'wx', mode: 0o600 });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
}

function handoff(view: ProjectView) {
  const { project, revisions, jobs, events, discussion } = view;
  const revision = revisions.find(item => item.generation === project.generation);
  const active = jobs.filter(job => job.generation === project.generation);
  return [
    '# ' + project.name, '', 'This handoff is generated from the project history. Open Swarm to submit updates.', '',
    'Status: ' + project.phase + ' · Run ' + project.generation,
    'Source: repository/ · Target branch: ' + project.setup.branch,
    ...(project.base ? ['Planning commit: ' + project.base] : []),
    '', '## Objective', '', project.setup.objective, '', '## Constraints', '', project.setup.constraints || 'None recorded.',
    '', '## Owner decisions', '', ...(project.decisions.length ? project.decisions.map(decision => '- ' + decision.question + ' → ' + decision.answer) : ['None recorded.']),
    '', '## Plan and assignments', '',
    ...(revision ? ['Revision ' + revision.number + ' · ' + (revision.approved ? 'approved' : 'awaiting approval'), revision.plan.summary, '',
      ...revision.plan.tasks.map(task => {
        const job = active.find(item => item.taskId === task.id && item.mode === 'review' && item.status !== 'done')
          ?? active.find(item => item.taskId === task.id && item.mode === 'implement');
        return '- ' + task.title + ' [' + (job?.mode === 'review' ? 'review ' + job.status : job?.status ?? 'waiting') + '] · ' + task.instructions +
          (task.dependsOn.length ? ' · Depends on ' + task.dependsOn.join(', ') : '');
      })] : ['The project lead is preparing a plan.']),
    ...(project.question ? ['', 'Owner input needed: ' + project.question.prompt] : []),
    ...(project.delivery ? ['', '## Verified delivery', '', project.delivery.url ?? project.delivery.branch ?? '',
      'Commit: ' + project.delivery.sha, ...project.delivery.checks.map(check => '- Passed: ' + check)] : []),
    ...(view.meetings?.length ? ['', '## Project meetings', '', ...view.meetings.slice(0, 5).map(m =>
      '- #' + m.number + ' · ' + m.state + ' · ' + m.agenda + (m.outcome?.type === 'decide'
        ? '\n  Decision: ' + m.outcome.decision + '\n  Dissent: ' + m.outcome.dissent +
          '\n  Follow-up: ' + m.outcome.responsible + ' · ' + m.outcome.taskTitle : ''))] : []),
    '', '## Recent activity', '', ...events.slice(0, 12).reverse().map(event => '- ' + event.createdAt + ' · ' + event.message.replace(/\s+/g, ' ').slice(0, 260)),
    ...(discussion.length ? ['', '## Town Hall', '', ...discussion.slice(-8).map(post =>
      '- ' + post.role + ' · ' + post.text.replace(/\s+/g, ' ').slice(0, 280))] : []),
    '', 'Read project.json for the plan, findings, assignments, and results. Read history.jsonl for the complete activity timeline and town-hall.jsonl for the project discussion.', '',
  ].join('\n');
}

async function projectFiles(db: DatabaseSync, pkg: Package, force: boolean) {
  const lastEvent = Number(db.prepare('SELECT COALESCE(MAX(id),0) AS id FROM events').get()?.id);
  if (!force && lastEvent === pkg.lastEvent) return;
  const view = await workflow.details(adapt(db), pkg.id, true);
  await atomicWrite(join(pkg.path, 'project.json'), JSON.stringify({
    version: 1, project: view.project, meetings: view.meetings, reviewer: view.reviewer, assignments: view.assignments, revisions: view.revisions, jobs: view.jobs,
  }, null, 2) + '\n');
  await atomicWrite(join(pkg.path, 'history.jsonl'), [...view.events].reverse().map(event => JSON.stringify(event)).join('\n') + '\n');
  await atomicWrite(join(pkg.path, 'town-hall.jsonl'), view.discussion.map(post => JSON.stringify(post)).join('\n') +
    (view.discussion.length ? '\n' : ''));
  await atomicWrite(join(pkg.path, 'START_HERE.md'), handoff(view));
  pkg.lastEvent = lastEvent;
}

export class LocalStore {
  readonly projectsRoot: string;
  readonly activity = new LocalActivity();
  private readonly catalog: string;
  private readonly packages = new Map<string, Package>();
  private readonly previousRoom = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly copies = new Map<string, Promise<void>>();
  private readonly shutdown = new AbortController();

  private constructor(root: string) {
    this.projectsRoot = join(root, 'projects');
    this.catalog = join(root, 'catalog.sqlite');
  }

  static async open(root: string) {
    const store = new LocalStore(root);
    await mkdir(store.projectsRoot, { recursive: true, mode: 0o700 });
    const db = connect(store.catalog);
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS enrollment_codes(code_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS runners(id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL,
          registration TEXT NOT NULL, last_seen TEXT NOT NULL DEFAULT (now()), revoked INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS packages(id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE);
      `);
      db.exec(runnerControlSchema);
      db.exec(routineSchema);
      db.exec(wikiGrantSchema + runbookSchema);
      if (!db.prepare("SELECT name FROM pragma_table_info('wiki_grants') WHERE name='runbook'").get()) {
        db.exec('ALTER TABLE wiki_grants ADD COLUMN runbook TEXT');
      }
      // A reopened or restored package needs fresh consent, even at the same path.
      db.exec('DELETE FROM wiki_grants');
      db.exec(controlSchema);
      db.exec(directorySchema + templateSchema + departmentSchema);
      db.exec(loginSchema);
      db.exec(pairingSchema);
      const saved = db.prepare('SELECT path FROM packages').all().map(row => String(row.path));
      const discovered = (await readdir(store.projectsRoot, { withFileTypes: true }))
        .filter(entry => entry.isDirectory() && entry.name.endsWith('.swarm')).map(entry => join(store.projectsRoot, entry.name));
      for (const path of new Set([...saved, ...discovered])) {
        try { await store.openProject(path); }
        catch (error) { console.warn('Could not open Swarm package', path, String(error)); }
      }
    } finally { db.close(); }
    return store;
  }

  private serial<T>(work: () => Promise<T>) {
    const operation = this.queue.then(work);
    this.queue = operation.catch(() => {});
    return operation;
  }

  private connectProject(path: string, readOnly = false) {
    const db = connect(join(path, 'project.sqlite'), readOnly);
    try {
      db.prepare('ATTACH DATABASE $1 AS catalog').run({ '$1': this.catalog });
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  private async use<T>(pkg: Package | undefined, work: (db: Database) => Promise<T>,
    mode: 'read' | 'read-with-catalog' | 'write' = 'write') {
    const readOnly = mode !== 'write';
    const db = !pkg ? connect(this.catalog, readOnly)
      : mode === 'read' ? connect(join(pkg.path, 'project.sqlite'), true) : this.connectProject(pkg.path, readOnly);
    try {
      db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
      let result: T;
      try {
        let changed = false;
        result = await withCheckpoints(adapt(db), work, () => { changed = true; });
        db.exec('COMMIT');
        if (changed) this.activity.changed();
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      if (pkg && !readOnly) {
        await projectFiles(db, pkg, false).catch(error => console.error('Could not update project handoff', String(error)));
      }
      return result;
    } finally { db.close(); }
  }

  async openProject(source: string) {
    const path = resolve(source);
    requireCondition(isAbsolute(source) && path.endsWith('.swarm'), 'Enter an absolute path to a .swarm folder', 422);
    let text: string;
    try { text = await readFile(join(path, 'swarm.json'), 'utf8'); }
    catch { throw new HttpError(422, 'Choose a .swarm folder containing swarm.json'); }
    let data: unknown;
    try { data = JSON.parse(text); }
    catch { throw new HttpError(422, 'This .swarm manifest is not valid JSON'); }
    const meta = manifest.parse(data);
    // Read the existing database before making the package available to the workflow.
    const projectId = await this.serial(async () => {
      const existing = this.packages.get(meta.id);
      requireCondition(!existing || existing.path === path, 'This project is already open from another folder');
      requireCondition((await readdir(path)).includes('project.sqlite'), 'This .swarm folder has no project database', 422);
      const db = this.connectProject(path);
      const pkg = existing ?? { id: meta.id, path };
      try {
        const row = db.prepare('SELECT id FROM projects').all();
        requireCondition(row.length === 1 && row[0].id === meta.id, 'Package database does not match its manifest', 422);
        if (!existing) {
          db.exec('BEGIN IMMEDIATE');
          db.exec(historySchema + townHallSchema + meetingSchema + staffingSchema + mailboxSchema + budgetSchema + knowledgeSchema + deliverableSchema + transferSchema);
          await backfillDiscussion(adapt(db));
          await withCheckpoints(adapt(db), client => workflow.requeueLocalAttempts(client, pkg.id, localRunnerId));
          db.exec('COMMIT');
        }
        await projectFiles(db, pkg, true);
      } finally { db.close(); }
      await this.use(undefined, catalog => catalog.query(
        'INSERT INTO packages(id,path) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET path=excluded.path', [pkg.id, pkg.path]));
      this.packages.set(pkg.id, pkg);
      if (!existing) this.activity.changed();
      return pkg.id;
    });
    this.archiveSource(projectId);
    return projectId;
  }

  async createProject(setup: ProjectSetup, sourcePath?: string) {
    if (setup.repository === 'local') {
      requireCondition(setup.runnerIds.length === 1 && setup.runnerIds[0] === localRunnerId,
        'Local Git projects use the built-in runner', 422);
    } else requireCondition(!sourcePath, 'Choose a GitHub repository or a local source folder', 422);
    const id = randomUUID();
    const slug = setup.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 46) || 'project';
    const path = join(this.projectsRoot, slug + '-' + id.slice(0, 8) + '.swarm');
    const staging = path + '.creating-' + id;
    await mkdir(staging, { mode: 0o700 });
    try {
      const repo = join(staging, 'repository');
      const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
      const run = (args: string[], label: string, cwd = staging) =>
        checked('git', ['-c', 'core.hooksPath=' + join(staging, 'hooks'), ...args], label,
          { cwd, env, signal: AbortSignal.timeout(180_000) });
      if (sourcePath || setup.repository !== 'local') {
        const source = sourcePath ? resolve(sourcePath) : setup.repository;
        if (sourcePath) {
          requireCondition(isAbsolute(sourcePath), 'Enter an absolute path to a Git repository', 422);
          requireCondition(await run(['rev-parse', '--is-inside-work-tree'], 'Check local source', source) === 'true',
            'Local source must be a Git checkout', 422);
          requireCondition(!await run(['status', '--porcelain'], 'Check source status', source),
            'Commit local source changes before importing', 422);
        }
        await run(['clone', '--no-hardlinks', '--branch', setup.branch, '--', source, repo], 'Import source repository');
        if (sourcePath) await run(['remote', 'remove', 'origin'], 'Detach imported checkout', repo);
      } else {
        await run(['init', '-b', setup.branch, repo], 'Initialize project source');
        await run(['-c', 'user.name=Swarm', '-c', 'user.email=swarm@users.noreply.github.com',
          '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'Initialize Swarm project'], 'Record initial commit', repo);
      }
      await this.serial(async () => {
        const db = this.connectProject(staging);
        try {
          db.exec(projectSchema);
          db.exec(historySchema + townHallSchema + meetingSchema + staffingSchema + mailboxSchema + budgetSchema + knowledgeSchema + deliverableSchema + transferSchema);
          db.exec('BEGIN IMMEDIATE');
          await withCheckpoints(adapt(db), client => workflow.createProject(client, setup, id));
          db.exec('COMMIT');
          await projectFiles(db, { id, path: staging }, true);
        } finally { db.close(); }
      });
      await atomicWrite(join(staging, 'swarm.json'), JSON.stringify({ format: 'swarm', version: 1, id }) + '\n');
      await rename(staging, path);
      return await this.openProject(path);
    } finally { await rm(staging, { recursive: true, force: true }); }
  }

  transaction<T>(scope: Scope, work: (db: Database) => Promise<T>) {
    return this.serial(async () => {
      if (scope === 'catalog') return this.use(undefined, work);
      if ('project' in scope) {
        const pkg = this.packages.get(scope.project);
        requireCondition(pkg, 'Project not found', 404);
        return this.use(pkg, work, scope.readOnly === 'with-catalog' ? 'read-with-catalog' : scope.readOnly ? 'read' : 'write');
      }
      for (const pkg of this.packages.values()) {
        const db = connect(join(pkg.path, 'project.sqlite'), true);
        const found = (() => {
          try { return db.prepare('SELECT 1 FROM jobs WHERE id=$1').get({ '$1': scope.job }); }
          finally { db.close(); }
        })();
        if (found) return this.use(pkg, work, scope.readOnly ? 'read-with-catalog' : 'write');
      }
      throw new HttpError(404, 'Job not found');
    });
  }

  private async affected(runnerId?: string) {
    const rooms: RoomImpact[] = [];
    for (const pkg of this.packages.values()) {
      rooms.push(...await this.use(pkg, db => affectedRooms(db, { local: true, runnerId }), 'read'));
    }
    return rooms;
  }

  private async employeeAssignments(id: string) {
    const assignments: EmployeeAssignment[] = [];
    for (const pkg of this.packages.values()) {
      assignments.push(...await this.use(pkg, db => employeeQueue(db, id), 'read'));
    }
    return assignments;
  }

  retirement(id: string, change?: RetirementChange) {
    return this.serial(async () => {
      const responsibilities: Responsibility[] = [];
      for (const pkg of this.packages.values()) {
        responsibilities.push(...await this.use(pkg, db => projectResponsibilities(db, id, true), 'read-with-catalog'));
      }
      return this.use(undefined, db => retirement(db, id, change, responsibilities), change ? 'write' : 'read');
    });
  }

  previewEmployee(id: string) {
    return this.serial(async () => {
      const assignments = await this.employeeAssignments(id);
      return this.use(undefined, db => previewEmployee(db, id, assignments), 'read');
    });
  }

  manageEmployee(id: string, change: StaffAction) {
    return this.serial(async () => {
      const assignments = change.type === 'pause' && change.preview ? await this.employeeAssignments(id) : undefined;
      return this.use(undefined, db => manageEmployee(db, id, change, assignments));
    });
  }

  previewRunner(id: string) {
    return this.serial(async () => {
      const rooms = await this.affected(id);
      return this.use(undefined, db => previewRunner(db, id, rooms), 'read');
    });
  }

  revokeRunner(id: string, preview?: string) {
    return this.serial(async () => {
      requireCondition(id !== localRunnerId, 'The built-in runner is managed by the local app');
      const rooms = preview ? await this.affected(id) : undefined;
      return this.use(undefined, db => revokeRunner(db, id, preview, rooms));
    });
  }

  changeRunner(id: string, change: RunnerChange) {
    return this.serial(async () => {
      if (change.preview) {
        const rooms = await this.affected(id);
        return this.use(undefined, db => changeRunner(db, id, change, rooms));
      }
      let busy = false;
      if (!change.paused) {
        for (const pkg of this.packages.values()) {
          busy = await this.use(pkg, db => outstanding(db, id), 'read');
          if (busy) break;
        }
      }
      return this.use(undefined, db => changeRunner(db, id, change, busy));
    });
  }

  dailyDigest() {
    return this.serial(async () => {
      const report = new Digest();
      for (const pkg of this.packages.values()) await this.use(pkg, db => report.include(db, true), 'read');
      return report.result();
    });
  }

  companyUsage() {
    return this.serial(async () => {
      const report = new UsageReport();
      for (const pkg of this.packages.values()) await this.use(pkg, db => report.include(db), 'read');
      return report.result();
    });
  }

  previewCompany() {
    return this.serial(async () => {
      const rooms = await this.affected();
      return this.use(undefined, db => previewControl(db, rooms), 'read');
    });
  }

  company(change?: ControlChange) {
    return this.serial(async () => {
      if (change?.preview) {
        const rooms = await this.affected();
        return this.use(undefined, db => control(db, change, rooms));
      }
      const totals = { active: 0, queued: 0, publishing: 0 };
      for (const pkg of this.packages.values()) {
        const counts = await this.use(pkg, countWork, 'read');
        totals.active += counts.active;
        totals.queued += counts.queued;
      }
      return this.use(undefined, db => control(db, change, totals), change ? 'write' : 'read');
    });
  }

  allocations() {
    return this.serial(async () => {
      const rows = [];
      for (const pkg of this.packages.values()) {
        rows.push(...await this.use(pkg, allocations, 'read'));
      }
      return rows;
    });
  }

  board() {
    return this.serial(async () => {
      const employees = await this.use(undefined, directory, 'read');
      const cards = [];
      for (const pkg of this.packages.values()) {
        cards.push(...await this.use(pkg, db => companyBoard(db, employees), 'read'));
      }
      return cards;
    });
  }

  summaries() {
    return this.serial(async () => {
      const groups = [];
      for (const pkg of this.packages.values()) {
        const items = await this.use(pkg, workflow.projects, 'read');
        groups.push(...items.map(item => ({ ...item, packagePath: pkg.path })));
      }
      return groups.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }

  detail(projectId: string) {
    return this.serial(async () => {
      const pkg = this.packages.get(projectId);
      requireCondition(pkg, 'Project not found', 404);
      const view = await this.use(pkg, db => workflow.details(db, projectId), 'read');
      view.project.packagePath = pkg.path;
      return view;
    });
  }

  archiveSource(projectId: string, jobId?: string) {
    const previous = this.copies.get(projectId) ?? Promise.resolve();
    const pending = previous.then(async () => {
      if (this.shutdown.signal.aborted) return;
      const item = await this.transaction({ project: projectId }, async db => {
        const view = await workflow.details(db, projectId);
        if (view.project.repository === 'local') return;
        const revisions = new Set<string>();
        for (const job of view.jobs) {
          if ((jobId && job.id !== jobId) || !archivesSource(job.mode)) continue;
          // Repair reuses the implementation job and clears its result. The review
          // retains the rejected SHA, even on a final verdict that exhausted repairs.
          if (job.status !== 'done' && !(job.mode === 'review' && job.status === 'failed' && job.result)) continue;
          const outcome = completionSchemas[job.mode].parse(job.result);
          revisions.add(outcome.sha);
          if ('base' in outcome && typeof outcome.base === 'string') revisions.add(outcome.base);
        }
        return { revisions, path: this.packages.get(projectId)!.path };
      });
      if (!item) return;
      const cwd = join(item.path, 'repository');
      for (const sha of item.revisions) {
        const ref = 'refs/swarm/archive/' + sha;
        const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(60_000)]);
        const options = { cwd, signal, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } };
        const available = await checked('git', ['for-each-ref', '--format=%(objectname)', ref], 'Check archived source', options);
        if (available === sha) continue;
        const hasObject = await checked('git', ['cat-file', '-e', sha + '^{commit}'], 'Check local source', options)
          .then(() => true, () => false);
        if (hasObject) await checked('git', ['update-ref', ref, sha], 'Archive local source', options);
        else await checked('git', ['fetch', '--no-tags', '--no-write-fetch-head', 'origin', sha + ':' + ref], 'Archive GitHub source', options);
      }
    }).catch(error => {
      if (!this.shutdown.signal.aborted) console.warn('Could not archive GitHub source for project', projectId, String(error));
    }).finally(() => {
      if (this.copies.get(projectId) === pending) this.copies.delete(projectId);
    });
    this.copies.set(projectId, pending);
  }

  async stop() {
    this.shutdown.abort();
    await Promise.allSettled(this.copies.values());
  }

  applyDelivery(projectId: string) {
    return this.transaction({ project: projectId }, async db => {
      const { project } = await workflow.details(db, projectId);
      requireCondition(!await pausedFor(db, projectId, project.generation), 'Company paused. Resume before applying a delivery.');
      requireCondition(project.setup.repository === 'local' && project.phase === 'delivered' &&
        project.delivery?.branch && !project.delivery.url, 'No verified local branch is ready to apply');
      const delivery = project.delivery;
      if (delivery.applied) return;
      const pkg = this.packages.get(projectId)!;
      const cwd = join(pkg.path, 'repository');
      const opt = { cwd, signal: AbortSignal.timeout(15_000) };
      try {
        const git = (args: string[], label: string) => checked('git', ['-c', 'core.hooksPath=' + join(pkg.path, 'hooks'), ...args], label, opt);
        requireCondition(await git(['symbolic-ref', '--short', 'HEAD'], 'Check local target branch') === project.setup.branch,
          'Check out the project target branch before applying');
        requireCondition(!await git(['status', '--porcelain'], 'Check local checkout'), 'Commit local changes before applying');
        requireCondition(await git(['rev-parse', 'refs/heads/' + delivery.branch], 'Check verified integration branch') === delivery.sha,
          'The integration branch changed after verification');
        await git(['merge', '--ff-only', delivery.sha], 'Apply verified local branch');
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(409, error instanceof Error ? error.message.slice(0, 500) : 'Local branch could not be applied');
      }
      await workflow.recordApplied(db, projectId);
    });
  }

  async setLocalRunner(registration: Registration) {
    const secret = workflow.token();
    await this.transaction('catalog', db => db.query(`
      INSERT INTO runners(id,token_hash,registration) VALUES($1,$2,$3)
      ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash,registration=excluded.registration,revoked=0
    `, [localRunnerId, workflow.hash(secret), registration]));
    return secret;
  }

  claim(secret: string) {
    return this.serial(async () => {
      const runner = await this.use(undefined, async db => {
        const r = await workflow.identifyRunner(db, secret);
        await db.query('UPDATE runners SET last_seen=now() WHERE id=$1', [r.id]);
        return r;
      });
      const busy = new Set<string>();
      let active = 0;
      const totalByPackage = new Map<string, number>();
      for (const pkg of this.packages.values()) {
        const total = await this.use(pkg, async db => {
          await workflow.reap(db);
          for (const id of await occupied(db)) busy.add(id);
          const { rows } = await db.query<{ total: number }>(
            "SELECT count(*) AS total FROM jobs WHERE runner_id=$1 AND status='running'", [runner.id]);
          return rows[0].total;
        });
        totalByPackage.set(pkg.id, total);
        active += total;
      }
      if (active >= runner.registration.slots) return null;
      const rooms = [...this.packages.values()];
      const start = rooms.findIndex(room => room.id === this.previousRoom.get(runner.id)) + 1;
      for (const pkg of [...rooms.slice(start), ...rooms.slice(0, start)]) {
        const claim = await this.use(pkg, db => workflow.claim(db, runner,
          runner.registration.slots - active + (totalByPackage.get(pkg.id) ?? 0), busy, true));
        if (!claim) continue;
        this.previousRoom.set(runner.id, pkg.id);
        if (claim.job.project.repository === 'local') {
          requireCondition(runner.id === localRunnerId, 'Local project requires the built-in runner', 403);
          claim.job.project.localRepository = join(pkg.path, 'repository');
        }
        return claim;
      }
      return null;
    });
  }

  async prepareRoutines(now = Date.now(), signal = this.shutdown.signal) {
    const due = await this.transaction('catalog', db => dueProjects(db, now));
    await maintainProjects(due, signal, async project => {
      if (this.packages.has(project)) {
        await this.transaction({ project }, db => advanceRoutine(db, project, true, now));
      }
    });
  }

  sweep(signal = this.shutdown.signal) {
    return this.serial(() => maintainProjects(this.packages.values(), signal, pkg => this.use(pkg, workflow.reap)));
  }
}
