import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pipeline } from 'node:stream/promises';

type Target = { port: number; model: string; maxRequests: number };

// OpenCode's step setting can still allow another completion. Count calls before forwarding.
export async function localModel(target: Target, parent: AbortSignal) {
  const key = randomBytes(32).toString('hex');
  const control = new AbortController();
  const signal = AbortSignal.any([parent, control.signal]);
  let requests = 0;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer ' + key) {
      res.writeHead(403).end();
      return;
    }
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) throw new Error('Request too large');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks).toString('utf8');
      if (JSON.parse(body)?.model !== target.model) throw new Error('Unexpected model');
      signal.throwIfAborted();
      if (requests >= target.maxRequests) {
        control.abort(new Error('OpenCode reached the model request limit for this attempt.'));
        res.writeHead(429).end();
        return;
      }
      requests++;
      const disconnected = new AbortController();
      res.once('close', () => disconnected.abort());
      // A direct connection avoids ambient HTTP proxy settings. Never forward headers or follow a redirect.
      const upstream = await new Promise<IncomingMessage>((resolve, reject) => {
        const model = request({
          hostname: '127.0.0.1', port: target.port, path: '/v1/chat/completions', method: 'POST',
          agent: false, headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.any([signal, disconnected.signal]),
        }, resolve);
        model.on('error', reject);
        model.end(body);
      });
      if (upstream.statusCode !== 200) {
        upstream.destroy();
        throw new Error('Model unavailable');
      }
      res.writeHead(200, { 'Content-Type': upstream.headers['content-type'] ?? 'text/event-stream' });
      await pipeline(upstream, res, { signal });
    } catch {
      if (!signal.aborted) control.abort(new Error('OpenCode could not complete a request to the configured local model.'));
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    key, signal, url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1',
    count: () => requests,
    async close() {
      control.abort();
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
