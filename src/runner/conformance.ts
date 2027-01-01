import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adapterJob, type AdapterJob, type AgentMode } from '../shared/protocol.js';
import { planProblem } from '../shared/plan-check.js';
import { runAdapter } from './adapter.js';
import { configSchema, manifest, registration, type Adapter } from './config.js';

const heading = 'Swarm demonstration · Dispatch';
const folder = 'swarm-demo';
const file = 'dispatch.txt';
const brief = `Create only ${folder}/${file} containing the heading "${heading}" and no other text.`;

function sample(adapter: Adapter, mode: AgentMode, workspace: string): AdapterJob {
  const runnerId = randomUUID();
  const worker = 'builtin' in adapter || adapter.modes.includes('implement') ? adapter.name : 'fixture-worker';
  const task = {
    id: 'dispatch', title: 'Dispatch', role: 'writer', dependsOn: [],
    instructions: brief,
    acceptance: ['The first line of swarm-demo/dispatch.txt is exactly "' + heading + '".'],
  };
  const plan = {
    summary: brief, teams: [{ id: 'team', name: 'Dispatch', mission: brief }],
    roles: [{ id: task.role, team: 'team', title: 'Writer', agent: { runnerId, adapter: worker } }],
    tasks: [task], checks: [{ executable: 'node', args: ['-e',
      `if(require("node:fs").readFileSync("swarm-demo/dispatch.txt","utf8").split(/\\r?\\n/)[0]!==${JSON.stringify(heading)})process.exit(1)`] }],
  };
  return adapterJob.parse({
    version: 1, id: randomUUID(), mode, workspace, attempt: 1, label: 'Check ' + mode,
    adapter: adapter.name, expectedManifest: manifest(adapter),
    project: { id: randomUUID(), generation: 1, name: 'Dispatch', objective: brief,
      constraints: 'Offline protocol sample. Use only the sample files.', repository: 'local', branch: 'main', base: 'a'.repeat(40) },
    input: {
      decisions: [{ question: 'May the adapter create the demonstration file?', answer: 'Yes' }],
      roster: [{ id: runnerId, name: 'Sample computer', adapters: [{ name: worker, modes: ['implement'] }] }],
      focus: mode === 'investigate' ? { focus: 'verification', brief } : undefined,
      plan: ['critique', 'revise', 'implement', 'review'].includes(mode) ? plan : undefined,
      task: mode === 'implement' || mode === 'review' ? task : undefined,
      submission: mode === 'review' ? { task: task.id, ref: 'sample/dispatch', sha: 'b'.repeat(40),
        summary: 'Candidate heading', checks: [] } : undefined,
    },
  });
}

// Compare only the expected files. Do not follow links or read unbounded adapter output.
async function validFiles(workspace: string, mode: AgentMode, submitted: string) {
  if (!(await lstat(workspace)).isDirectory()) return false;
  const path = join(workspace, folder);
  const entries = await readdir(workspace, { withFileTypes: true });
  if (entries.length !== 1 || entries[0].name !== folder || !entries[0].isDirectory()) return false;
  const files = await readdir(path, { withFileTypes: true });
  if (mode !== 'review' && mode !== 'implement') return files.length === 0;
  if (files.length !== 1 || files[0].name !== file || !files[0].isFile()) return false;
  const target = join(path, file);
  if ((await lstat(target)).size > 4096) return false;
  const content = await readFile(target, 'utf8');
  if (mode === 'review') return content === submitted + '\n';
  return content.replace(/(?:\r?\n)+$/, '') === heading;
}

type Result = Awaited<ReturnType<typeof runAdapter>>;
function validDecision(job: AdapterJob, result: Result, correct: boolean) {
  if ('criteria' in result) return result.criteria.length === 1 && result.criteria[0].passed === correct;
  if ('investigations' in result) return result.question ? result.investigations.length === 0
    : new Set(result.investigations.map(item => item.focus)).size === 3;
  if ('plan' in result) {
    if (!result.plan) return !!result.question;
    return !result.question && !planProblem(result.plan, agent => job.input.roster.some(runner =>
      runner.id === agent.runnerId && runner.adapters.some(a => a.name === agent.adapter && a.modes.includes('implement'))));
  }
  return true;
}

async function probe(adapter: Adapter, mode: AgentMode, correct: boolean, signal: AbortSignal) {
  const root = await mkdtemp(join(tmpdir(), 'swarm-check-'));
  const workspace = join(root, 'workspace');
  const home = join(root, 'home');
  try {
    await mkdir(home);
    await mkdir(join(workspace, folder), { recursive: true });
    const submitted = correct ? heading : 'Incorrect heading';
    if (mode === 'review') await writeFile(join(workspace, folder, file), submitted + '\n');
    const job = sample(adapter, mode, workspace);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    const result = await runAdapter(adapter, job, deadline, () => {}, undefined, home)
      .catch(() => undefined);
    if (deadline.aborted) return signal.aborted ? 'cancelled' : '15 second deadline exceeded';
    if (!result) return 'process or JSON Lines protocol failed';
    if (!validDecision(job, result, correct)) return 'incorrect decision or incomplete result';
    if (!await validFiles(workspace, mode, submitted)) return mode === 'implement'
      ? 'expected only the approved dispatch heading' : 'read-only sample changed';
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

// Only controlled messages reach the CLI. Parser errors, argv, paths, and the
// provider's output may all contain credentials or unrelated private material.
export async function checkAdapter(path: string, name: string, signal: AbortSignal) {
  const selected = await readFile(path, 'utf8').then(text => {
    const config = configSchema.parse(JSON.parse(text));
    const declared = registration(config).adapters.find(item => item.name === name);
    const adapter = config.adapters.find(item => item.name === name);
    if (declared && adapter && new Set(declared.modes).size === declared.modes.length) return { adapter, modes: declared.modes };
  }).catch(() => undefined);
  if (!selected) throw Error('Check the runner config, unique adapter names and declared modes.');
  const { adapter, modes } = selected;
  if ('builtin' in adapter && adapter.builtin !== 'reference') throw Error('Choose a trusted process adapter or the offline reference.');
  for (const mode of modes) {
    for (const correct of mode === 'review' ? [true, false] : [true]) {
      if (signal.aborted) throw Error('Adapter check cancelled.');
      const label = mode === 'review' ? (correct ? 'review valid submission' : 'review incorrect submission') : mode;
      const error = await probe(adapter, mode, correct, signal).catch(() => 'temporary workspace failed');
      if (error) throw Error('FAIL ' + label + ' · ' + error);
      console.log('PASS ' + label);
    }
  }
}
