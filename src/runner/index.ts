import { setTimeout as delay } from 'node:timers/promises';
import { existsSync } from 'node:fs';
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
    console.log('Swarm runner\n  init CONFIG SERVER [--reference]\n  check-adapter CONFIG NAME (run a trusted process on sample jobs)\n  pair CONFIG (approve this PC from Runners)\n  enroll CONFIG (from SWARM_ENROLLMENT_CODE or stdin)\n  start CONFIG');
    return;
  }
  if (!file) throw new Error('Provide the runner config path');
  const path = resolve(file);
  if (command === 'check-adapter') {
    if (!value || option !== undefined) throw Error('Usage: check-adapter CONFIG NAME');
    const { checkAdapter } = await import('./conformance.js');
    const stop = new AbortController();
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());
    return checkAdapter(path, value, stop.signal);
  }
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
  if ((command === 'pair' || command === 'enroll') && existsSync(credentials)) {
    throw new Error('Credentials already exist. Start this runner or use a new config.');
  }
  if (command === 'pair') {
    const { code, proof } = z.object({
      code: z.string().regex(/^[A-F0-9]{12}$/), proof: credentialsSchema.shape.token,
    }).parse(await post(config, 'pair', registration(config)));
    console.log('Open ' + new URL('/runners', config.server).href + ' in a trusted browser.');
    console.log('Review this computer with code ' + code.match(/.{4}/g)!.join('-') + ' within 10 minutes.');
    const deadline = Date.now() + 10 * 60_000;
    const response = z.discriminatedUnion('status', [
      z.object({ status: z.literal('pending') }), z.object({ status: z.literal('paired'), id }),
    ]);
    while (Date.now() < deadline) {
      await delay(3000);
      const result = response.parse(await post(config, 'pair/confirm', {}, proof));
      if (result.status !== 'paired') continue;
      await writeFile(credentials, JSON.stringify({ id: result.id, token: proof, server: config.server }) + '\n',
        { flag: 'wx', mode: 0o600 });
      console.log('Paired ' + config.name + '. Start the runner to accept work.');
      return;
    }
    throw new Error('Pairing expired. Run pair again.');
  }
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
