// Offline, deterministic process adapter for the disposable reports repository only.
// Keep this directory outside the repository assigned to the runner.
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { lstat, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const contents = async file => (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
const asset = file => contents(new URL(file, import.meta.url));
const question = 'Which report columns should the export include?';
const task = {
  id: 'export', role: 'developer', title: 'Add CSV export to the reports page',
  instructions: 'Implement the Export CSV button in export.js. Keep the report and the checks unchanged.',
  dependsOn: [], acceptance: [
    'Download reports.csv containing visible columns in table order.',
    'Preserve commas, quotes, line breaks, empty cells and Unicode. Prefix formula-like cells with an apostrophe.',
  ],
};

async function handle({ version, project, workspace, mode, input }) {
  if (version !== 1 || project.objective !== task.title) throw Error('Use the CSV pilot brief.');
  const files = ['index.html', 'verify.cjs', 'export.js'];
  const entries = (await readdir(workspace)).filter(name => name !== '.git');
  if (entries.length !== files.length || entries.some(name => !files.includes(name))) throw Error('Use only the starter files.');
  for (const name of files) {
    const path = join(workspace, name);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32768) throw Error('Invalid pilot file.');
    if ((mode !== 'review' || name !== 'export.js') && await contents(path) !== await asset('starter/' + name)) {
      throw Error('Starter file changed.');
    }
  }
  if (!input.decisions.length && mode === 'delegate') {
    return { investigations: [], question: { prompt: question, options: ['Visible columns only'] } };
  }
  const decision = input.decisions.at(-1);
  if (decision?.question !== question || decision.answer !== 'Visible columns only') throw Error('Unknown pilot decision.');
  switch (mode) {
    case 'delegate':
      return { investigations: ['architecture', 'implementation', 'verification'].map(focus => ({
        focus, brief: 'Check the reports page and CSV contract for ' + focus + '.',
      })), question: null };
    case 'investigate':
    case 'critique':
      return { summary: 'Reports pilot', findings: ['The table has hidden IDs. Use the hidden attribute and run node verify.cjs.'] };
    case 'draft': {
      const builders = input.roster.filter(runner => runner.adapters.some(a => a.name === 'csv-builder' && a.modes.includes('implement')));
      if (builders.length !== 1) throw Error('Select one CSV builder.');
      return { plan: {
        summary: 'Export visible cells from the existing report.',
        teams: [{ id: 'reports', name: 'Reports', mission: 'Make reports downloadable.' }],
        roles: [{ id: task.role, team: 'reports', title: 'Developer', agent: { runnerId: builders[0].id, adapter: 'csv-builder' } }],
        tasks: [task], checks: [{ executable: 'node', args: ['verify.cjs'] }],
      }, question: null };
    }
    case 'revise':
      return { plan: input.plan, question: null };
    case 'implement':
    case 'review': {
      if (input.task?.id !== task.id || input.task.title !== task.title) throw Error('Unexpected task.');
      const solution = await asset('solution.js');
      const target = join(workspace, 'export.js');
      if (mode === 'review') {
        // Check a copy of the exact bytes reviewed. Only execute a known
        // solution with the trusted local checks, never a changed checkout.
        const submitted = await contents(target);
        const passed = submitted === solution;
        if (passed) {
          const cwd = await mkdtemp(join(tmpdir(), 'csv-review-'));
          try {
            await writeFile(join(cwd, 'export.js'), submitted);
            await writeFile(join(cwd, 'verify.cjs'), await asset('starter/verify.cjs'));
            execFileSync(process.execPath, ['verify.cjs'], { cwd, stdio: 'ignore', timeout: 5000 });
          } finally { await rm(cwd, { recursive: true, force: true, maxRetries: 3 }); }
        }
        return { criteria: task.acceptance.map(() => ({ passed, evidence: passed
          ? 'Matched the known solution and passed node verify.cjs on a separate copy.'
          : 'Submitted export.js differs from the pilot solution.' })) };
      }
      await writeFile(target, solution);
      return { summary: 'Added a visible-column download to export.js.', checks: [] };
    }
    default: throw Error('Unsupported assignment.');
  }
}

let raw = '';
for await (const chunk of process.stdin.setEncoding('utf8')) raw += chunk;
console.log(JSON.stringify({ type: 'result', result: await handle(JSON.parse(raw)) }));
