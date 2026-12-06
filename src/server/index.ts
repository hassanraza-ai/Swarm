import express from 'express';
import { resolve } from 'node:path';
import { createApp } from './app.js';
import { migrate, pool, transaction } from './db.js';
import { reap } from './workflow.js';

const ownerPassword = process.env.SWARM_OWNER_PASSWORD;
const origin = process.env.SWARM_ORIGIN ?? 'http://127.0.0.1:8080';
const url = new URL(origin);
const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
if (url.origin !== origin || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) {
  throw new Error('SWARM_ORIGIN must be an HTTPS origin, or an HTTP loopback origin for development');
}
if (!ownerPassword || ownerPassword.length < 16 || ownerPassword.length > 1024) {
  throw new Error('Set SWARM_OWNER_PASSWORD to a password of at least 16 characters');
}
await migrate(pool);
const app = createApp(pool, { ownerPassword, origin });
const web = resolve('dist/web');
app.use(express.static(web, { index: false, dotfiles: 'deny' }));
app.get(['/', '/projects/:id', '/runners'], (_req, res) => res.sendFile(resolve(web, 'index.html')));

const server = app.listen(Number(process.env.PORT ?? 8080), process.env.HOST ?? '127.0.0.1',
  () => console.log('Swarm listening for ' + origin));
const sweep = setInterval(() => {
  transaction(pool, reap).catch(error => console.error('Lease sweep failed', error));
}, 10_000);
sweep.unref();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    clearInterval(sweep);
    server.close(() => void pool.end());
  });
}
