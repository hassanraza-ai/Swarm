import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instructionsFor, outputSchema } from './provider.js';
import { adapterJob, resultSchemas } from '../shared/protocol.js';
import { checked } from './process.js';

let input = '';
for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
const job = adapterJob.parse(JSON.parse(input));
const { townHall } = job;
const temp = await mkdtemp(join(tmpdir(), 'swarm-codex-'));
try {
  const schema = join(temp, 'result.schema.json'), output = join(temp, 'result.json');
  await writeFile(schema, outputSchema(job));
  const instructions = instructionsFor(job, true);
  console.log(JSON.stringify({ type: 'progress', message: 'Codex started' }));
  await checked(process.env.CODEX_EXECUTABLE || 'codex', [
    'exec', '--ignore-user-config', '--ephemeral',
    '-c', 'approval_policy="never"', '-c', 'sqlite_home=' + JSON.stringify(temp),
    ...(townHall ? [
      '-c', 'mcp_servers.swarm_town_hall.url=' + JSON.stringify(townHall.url + '/mcp'),
      '-c', 'mcp_servers.swarm_town_hall.bearer_token_env_var="SWARM_TOWN_HALL_TOKEN"',
      '-c', 'mcp_servers.swarm_town_hall.tools.post_message.approval_mode="approve"',
      '-c', 'shell_environment_policy.exclude=["SWARM_TOWN_HALL_TOKEN"]',
    ] : []),
    '--sandbox', job.mode === 'implement' ? 'workspace-write' : 'read-only', '--json',
    '--output-schema', schema, '--output-last-message', output, '-',
  ], 'Codex', { cwd: job.workspace, input: instructions, inheritProcessGroup: true,
    env: townHall ? { ...process.env, SWARM_TOWN_HALL_TOKEN: townHall.token } : undefined });
  const result = resultSchemas[job.mode].parse(JSON.parse(await readFile(output, 'utf8')));
  console.log(JSON.stringify({ type: 'result', result }));
} finally {
  await rm(temp, { recursive: true, force: true });
}
