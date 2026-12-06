import { hostname } from 'node:os';
import { dirname, resolve } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { configSchema, registration } from './config.js';
import { poll, post } from './poll.js';
import { id } from '../shared/protocol.js';

const credentialsSchema = z.object({ id, token: z.string().regex(/^[\w-]{43}$/), server: z.url() });
async function main() {
  const [command, file, value, option] = process.argv.slice(2);
  if (!command || ['help', '--help'].includes(command)) {
    console.log('Swarm runner\n  init CONFIG SERVER [--reference]\n  enroll CONFIG (from SWARM_ENROLLMENT_CODE or stdin)\n  start CONFIG');
    return;
  }
  if (!file) throw new Error('Provide the runner config path');
  const path = resolve(file);
  const credentials = path + '.credentials.json';
  if (command === 'init') {
    const config = configSchema.parse({
      server: value, name: hostname().slice(0, 100), publisher: false,
      adapters: [option === '--reference' ? { name: 'reference', builtin: 'reference' } : { name: 'codex', builtin: 'codex' }],
    });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Wrote ' + path);
    return;
  }
  const config = configSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  config.workRoot = resolve(dirname(path), config.workRoot);
  if (command === 'enroll') {
    let code = process.env.SWARM_ENROLLMENT_CODE ?? '';
    if (!code) {
      process.stderr.write('Paste the one-time enrollment code and press Enter.\n');
      for await (const line of process.stdin.setEncoding('utf8')) {
        code += line;
        if (code.includes('\n')) break;
      }
    }
    const enrolled = z.object({ id, token: credentialsSchema.shape.token }).parse(await post(
      config, 'enroll', { code: code.trim(), registration: registration(config) }));
    await writeFile(credentials, JSON.stringify({ ...enrolled, server: config.server }) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Enrolled ' + config.name);
    return;
  }
  if (command !== 'start') throw new Error('Unknown runner command: ' + command);
  const auth = credentialsSchema.parse(JSON.parse(await readFile(credentials, 'utf8')));
  if (auth.server !== config.server) throw new Error('Runner credentials belong to a different server');
  const shutdown = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => shutdown.abort());
  await poll(config, auth.token, shutdown.signal);
}
await main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
