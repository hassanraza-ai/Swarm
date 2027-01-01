import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { checked, isolatedEnvironment } from '../runner/process.js';
import { id, sha } from '../shared/protocol.js';

const manifest = z.object({ format: z.literal('swarm'), version: z.literal(1), id });
const receipt = z.object({ format: z.literal('swarm-backup'), version: z.literal(1), id,
  digest: z.string().regex(/^[0-9a-f]{64}$/) });
const readJSON = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as unknown;

// Hash ordered path/content pairs, including hidden files and empty directories.
// A closed package has no active transaction sidecars or linked object stores.
async function inventory(root: string) {
  const hash = createHash('sha256');
  let files = 0;
  async function visit(folder: string, prefix: string) {
    for (const name of (await readdir(folder)).sort()) {
      const path = join(folder, name);
      const key = prefix + name;
      const stat = await lstat(path);
      if (stat.isDirectory()) {
        hash.update(JSON.stringify([key, 'directory']));
        await visit(path, key + '/');
        continue;
      }
      if (!stat.isFile()) throw new Error('Linked files and special files are not portable.');
      if (/^project\.sqlite-(journal|wal|shm)$/i.test(key) || /^repository\/\.git\/.*\.lock$/i.test(key)) {
        throw new Error('Close Swarm and finish pending database or Git operations before copying.');
      }
      if (/^repository\/\.git\/(objects\/info\/(http-)?alternates|commondir|shallow)$/i.test(key)) {
        throw new Error('A complete standalone Git checkout is required.');
      }
      const data = createHash('sha256');
      for await (const chunk of createReadStream(path)) data.update(chunk);
      hash.update(JSON.stringify([key, data.digest('hex')]));
      files++;
    }
  }
  if (!(await lstat(root)).isDirectory()) throw new Error('Expected a package directory.');
  await visit(root, '');
  return { files, digest: hash.digest('hex') };
}

function inspectHistory(root: string, projectId: string) {
  const db = new DatabaseSync(join(root, 'project.sqlite'), { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
      throw new Error('Project database failed its integrity check.');
    }
    const rows = db.prepare('SELECT id, base, decisions, delivery FROM projects').all();
    if (rows.length !== 1 || rows[0].id !== projectId) throw new Error('Package identity mismatch.');
    const project = rows[0];
    const commits = new Set<string>();
    if (project.base) commits.add(sha.parse(project.base));
    if (project.delivery) {
      const delivery = JSON.parse(String(project.delivery));
      commits.add(sha.parse(delivery.sha));
      commits.add(sha.parse(delivery.base));
    }
    for (const job of db.prepare(`SELECT result FROM jobs WHERE mode IN ('inspect','implement','review','deliver')
      AND (status='done' OR result IS NOT NULL)`).iterate()) {
      const result = JSON.parse(String(job.result));
      commits.add(sha.parse(result?.sha));
      if (result?.base) commits.add(sha.parse(result.base));
    }
    const count = (table: string) => Number(db.prepare('SELECT count(*) AS n FROM ' + table).get()?.n);
    return { commits, revisions: count('revisions'), events: count('events'), jobs: count('jobs'),
      discussion: count('town_hall_posts'), decisions: z.array(z.unknown()).parse(JSON.parse(String(project.decisions))).length };
  } finally { db.close(); }
}

async function inspect(root: string) {
  const meta = manifest.parse(await readJSON(join(root, 'swarm.json')));
  const { commits, ...counts } = inspectHistory(root, meta.id);
  const cwd = join(root, 'repository');
  if (!(await lstat(join(cwd, '.git'))).isDirectory()) throw new Error('Expected a standalone Git repository.');
  const env = isolatedEnvironment();
  for (const key in env) if (/^GIT_/i.test(key)) delete env[key];
  Object.assign(env, { GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' });
  const git = (args: string[], input?: string) => checked('git', ['--git-dir=.git', ...args],
    'Validate offline project history', { cwd, env, input, signal: AbortSignal.timeout(300_000) });
  const head = await git(['rev-parse', '--verify', 'HEAD^{commit}']);
  await git(['fsck', '--full', '--no-dangling']);
  const expected = [...commits];
  for (let i = 0; i < expected.length; i += 1000) {
    const batch = expected.slice(i, i + 1000);
    const result = await git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], batch.join('\n') + '\n');
    if (result !== batch.map(value => value + ' commit').join('\n')) {
      throw new Error('A recorded commit is missing. Finish archiving project history before backup.');
    }
  }
  return { id: meta.id, head, ...counts, recordedCommits: commits.size };
}

export async function verifyBackup(folder: string) {
  const saved = receipt.parse(await readJSON(join(folder, 'receipt.json')));
  const root = join(folder, 'package');
  const snapshot = await inventory(root);
  if (saved.digest !== snapshot.digest) throw new Error('Backup contents differ from the saved receipt.');
  const report = await inspect(root);
  if (saved.id !== report.id) throw new Error('Backup identity mismatch.');
  return { ...report, ...snapshot };
}

// Reserve a new private folder. Only expose a discoverable .swarm directory
// after verification, and never replace a package already in the catalog.
export async function copyPackage(mode: 'backup' | 'restore', source: string, destination: string) {
  const from = await realpath(source);
  const parent = await realpath(dirname(resolve(destination)));
  const to = join(parent, basename(resolve(destination)));
  const rel = relative(from, to);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) throw new Error('Choose a destination outside the source.');
  if (to.endsWith('.swarm')) throw new Error('Choose a new parent folder without a .swarm suffix.');
  if (mode === 'backup' && !from.endsWith('.swarm')) throw new Error('Choose a closed .swarm project.');
  await mkdir(to, { mode: 0o700 });
  try {
    const backup = mode === 'backup';
    const before = backup ? await inventory(from) : await verifyBackup(from);
    const root = backup ? from : join(from, 'package');
    const copy = join(to, 'package');
    await cp(root, copy, { recursive: true, force: false, errorOnExist: true, preserveTimestamps: true });
    const snapshot = await inventory(copy);
    if (snapshot.digest !== before.digest || (await inventory(root)).digest !== before.digest) {
      throw new Error('Project changed during copy. Close all writers and try again.');
    }
    const report = await inspect(copy);
    if (backup) {
      const data = { format: 'swarm-backup', version: 1, id: report.id, digest: snapshot.digest };
      await writeFile(join(to, 'receipt.json'), JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
    } else {
      await rename(copy, join(to, 'project.swarm'));
    }
    return { ...report, ...snapshot, path: backup ? to : join(to, 'project.swarm') };
  } catch (error) {
    await rm(to, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}
