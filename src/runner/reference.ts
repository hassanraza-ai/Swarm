import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { adapterJob, type Plan } from '../shared/protocol.js';

let input = '';
for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
const job = adapterJob.parse(JSON.parse(input));
const roles = job.input.roster.flatMap(runner => {
  const adapter = runner.adapters.find(adapter => adapter.modes.includes('implement'));
  return adapter ? [{ runnerId: runner.id, adapter: adapter.name }] : [];
});
console.log(JSON.stringify({ type: 'progress', message: 'Reference adapter processing assignment' }));
let result: unknown;
switch (job.mode) {
  case 'delegate':
    result = job.input.decisions.length === 0 ? {
      investigations: [], question: { prompt: 'May the reference adapter add demonstration files to this repository?', options: ['Yes', 'No'] },
    } : {
      investigations: ['architecture', 'implementation', 'verification'].map(focus => ({
        focus, brief: 'Inspect the repository from the ' + focus + ' perspective.',
      })), question: null,
    };
    break;
  case 'investigate':
    result = { summary: 'Reference investigation complete', findings: ['Use independent files and verify the combined output.'] };
    break;
  case 'draft': {
    if (!roles[0]) throw new Error('No implementation adapter in roster');
    if (!job.input.decisions.some(decision => decision.answer.toLowerCase() === 'yes')) {
      throw new Error('The owner did not approve the reference demonstration');
    }
    const plan: Plan = {
      summary: 'Demonstrate two parallel worktrees and a dependent handoff.',
      teams: [{ id: 'delivery', name: 'Delivery', mission: 'Produce and verify the demonstration files.' }],
      roles: ['writer-a', 'writer-b'].map((id, index) => ({
        id, team: 'delivery', title: 'Writer ' + (index + 1), agent: roles[index % roles.length],
      })),
      tasks: [
        { id: 'first', title: 'Create first file', instructions: 'Write the first demonstration file.',
          role: 'writer-a', dependsOn: [], acceptance: ['The first file is present.'] },
        { id: 'second', title: 'Create second file', instructions: 'Write the second demonstration file.',
          role: 'writer-b', dependsOn: [], acceptance: ['The second file is present.'] },
        { id: 'handoff', title: 'Combine the handoff', instructions: 'Add the handoff record.',
          role: 'writer-a', dependsOn: ['first', 'second'], acceptance: ['All demonstration files are present.'] },
      ],
      checks: [{ executable: 'node', args: ['-e', "const f=require('node:fs'); for(const n of ['first','second','handoff']) if(!f.existsSync('swarm-demo/'+n+'.txt')) process.exit(1)"] }],
    };
    result = { plan, question: null };
    break;
  }
  case 'critique':
    result = { summary: 'Reference plan reviewed', findings: ['The verification command should run after both writers and the handoff.'] };
    break;
  case 'revise':
    result = { plan: job.input.plan, question: null };
    break;
  case 'review': {
    const task = job.input.task;
    if (!task) throw new Error('Missing task');
    const expected = task.id === 'handoff' ? ['first', 'second', 'handoff'] : [task.id];
    const incorrect: string[] = [];
    for (const id of expected) {
      const content = await readFile(join(job.workspace, 'swarm-demo', id + '.txt'), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      const specification = job.input.plan?.tasks.find(item => item.id === id);
      if (!specification || content.split(/\r?\n/, 1)[0] !== 'Swarm demonstration · ' + specification.title) incorrect.push(id);
    }
    result = { criteria: task.acceptance.map(() => ({
      passed: !incorrect.length, evidence: incorrect.length ? 'Restore the approved title in ' + incorrect.join(', ')
        : 'Read demonstration files for ' + expected.join(', '),
    })) };
    break;
  }
  case 'implement': {
    const task = job.input.task;
    if (!task) throw new Error('Missing task');
    await mkdir(join(job.workspace, 'swarm-demo'), { recursive: true });
    await writeFile(join(job.workspace, 'swarm-demo', task.id + '.txt'),
      'Swarm demonstration · ' + task.title + '\n' + job.input.commits.map(commit => commit.task).join(', ') + '\n');
    result = { summary: 'Wrote ' + task.id + '.txt', checks: [] };
    break;
  }
}
console.log(JSON.stringify({ type: 'result', result }));
