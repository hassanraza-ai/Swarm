// Generate an isolated pilot runner. No enrollment, sign-in or remote requests.
import { access, mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configSchema } from '../../dist/runner/config.js';

async function configure(role, server, destination, ...extra) {
  if (!['builder', 'reviewer', 'review-only'].includes(role) || !server || !destination || extra.length) {
    throw Error('Usage: node examples/csv-pilot/configure.mjs builder|reviewer|review-only SERVER NEW_CONFIG');
  }
  const review = role !== 'builder';
  const publisher = role === 'reviewer';
  const path = resolve(destination);
  const adapter = fileURLToPath(new URL('adapter.mjs', import.meta.url));
  const config = configSchema.safeParse({
    name: publisher ? 'Reports B · review and publish' : review ? 'Reports C · review only' : 'Reports A · plan and build',
    publisher, server, slots: 1, workRoot: path + '.work',
    adapters: [{
      name: review ? 'csv-review' : 'csv-builder', command: process.execPath, args: [adapter],
      modes: review ? ['review'] : ['delegate', 'investigate', 'draft', 'critique', 'revise', 'implement'],
    }],
  });
  if (!config.success) throw Error('Use a plain HTTPS workspace origin or an HTTP loopback address.');
  for (const item of ['adapter.mjs', 'solution.js', 'starter/export.js', 'starter/index.html', 'starter/verify.cjs']) {
    await access(new URL(item, import.meta.url));
  }
  for (const suffix of ['', '.credentials.json', '.work']) {
    try { await access(path + suffix); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    throw Error('Choose a fresh path. A configuration, credential or work directory already exists.');
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, JSON.stringify(config.data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(config.data.name + ' configured. Review the file before pairing.');
}

configure(...process.argv.slice(2)).catch(error => {
  console.error(error.code ? 'Cannot prepare the pilot. Check the example files and output directory.' : error.message);
  process.exitCode = 1;
});
