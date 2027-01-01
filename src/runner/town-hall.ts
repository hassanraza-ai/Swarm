import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import express, { type ErrorRequestHandler } from 'express';
import { z } from 'zod';
import { townHallMessage, townHallPost, townHallRead, type TownHallMessage } from '../shared/protocol.js';

interface Discussion {
  read: (after: string | undefined, signal: AbortSignal) => Promise<unknown>;
  post: (message: TownHallMessage, signal: AbortSignal) => Promise<unknown>;
}

const postResult = z.object({ id: z.uuid() });
const postsResult = z.object({ posts: z.array(townHallPost) });
const supportedVersions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const toolSchemas = {
  read_messages: townHallRead,
  post_message: townHallMessage,
};
const tools = [
  {
    name: 'read_messages',
    description: 'Read live posts from this project. To await replies, use the last post ID as after and set waitSeconds.',
    inputSchema: z.toJSONSchema(toolSchemas.read_messages),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'post_message',
    description: 'Post a Town Hall update or question as your assigned role. Use replyTo when answering another agent.',
    inputSchema: z.toJSONSchema(toolSchemas.post_message),
    annotations: { destructiveHint: false },
  },
];
const rpc = z.object({
  jsonrpc: z.literal('2.0'), method: z.string(), id: z.union([z.string(), z.number()]).optional(),
  params: z.unknown().optional(),
});

export async function startTownHall(discussion: Discussion, shutdown: AbortSignal) {
  shutdown.throwIfAborted();
  const token = randomBytes(32).toString('base64url');
  const expected = Buffer.from('Bearer ' + token);
  const relay = express();
  let host = '';
  relay.disable('x-powered-by');
  relay.use((req, res, next) => {
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host)) {
      res.status(403).json({ error: 'Invalid Town Hall origin' });
      return;
    }
    const actual = Buffer.from(req.headers.authorization ?? '');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      res.status(401).json({ error: 'Town Hall authorization required' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    next();
  });
  relay.use(express.json({ limit: '20kb' }));

  async function read(input: unknown) {
    const { after, waitSeconds = 0 } = townHallRead.parse(input);
    const deadline = Date.now() + waitSeconds * 1000;
    for (;;) {
      shutdown.throwIfAborted();
      const data = postsResult.parse(await discussion.read(after, shutdown));
      if (data.posts.length || Date.now() >= deadline) return data;
      await delay(Math.min(750, Math.max(0, deadline - Date.now())), undefined, { signal: shutdown });
    }
  }
  async function post(input: unknown) {
    shutdown.throwIfAborted();
    const message = townHallMessage.parse(input);
    if (message.text.includes(token)) {
      throw Object.assign(new Error('Remove the live discussion credential before posting.'), { status: 422 });
    }
    return postResult.parse(await discussion.post(message, shutdown));
  }
  relay.post('/messages', async (req, res) => { res.json(await read(req.body ?? {})); });
  relay.post('/post', async (req, res) => { res.status(201).json(await post(req.body)); });

  relay.post('/mcp', async (req, res) => {
    const header = req.headers['mcp-protocol-version'];
    if (header && (typeof header !== 'string' || !supportedVersions.includes(header))) {
      res.status(400).json({ error: 'Unsupported MCP protocol version' });
      return;
    }
    const parsed = rpc.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
      return;
    }
    const { method, id, params } = parsed.data;
    if (id === undefined) {
      res.status(202).end();
      return;
    }
    const envelope = { jsonrpc: '2.0', id };
    if (method === 'initialize') {
      const version = z.object({ protocolVersion: z.string() }).parse(params).protocolVersion;
      res.json({ ...envelope, result: {
        protocolVersion: supportedVersions.includes(version) ? version : supportedVersions[0],
        capabilities: { tools: {} }, serverInfo: { name: 'swarm-town-hall', version: '1.0.0' },
      } });
    } else if (method === 'ping') {
      res.json({ ...envelope, result: {} });
    } else if (method === 'tools/list') {
      res.json({ ...envelope, result: { tools } });
    } else if (method === 'tools/call') {
      const tool = z.object({ name: z.string(), arguments: z.unknown().optional() }).safeParse(params);
      if (!tool.success || !Object.hasOwn(toolSchemas, tool.data.name)) {
        res.json({ ...envelope, error: { code: -32602, message: 'Invalid Town Hall tool or arguments' } });
        return;
      }
      try {
        const result = tool.data.name === 'read_messages' ? await read(tool.data.arguments ?? {}) : await post(tool.data.arguments);
        res.json({ ...envelope, result: { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result } });
      } catch (error) {
        res.json({ ...envelope, result: { isError: true,
          content: [{ type: 'text', text: error instanceof Error ? error.message : 'Town Hall request failed' }],
        } });
      }
    } else {
      res.json({ ...envelope, error: { code: -32601, message: 'Method not found' } });
    }
  });
  relay.all('/mcp', (_req, res) => { res.set('Allow', 'POST').status(405).end(); });
  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    const status = error instanceof z.ZodError ? 422 : typeof error.status === 'number' ? error.status : 502;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Town Hall request failed' });
  };
  relay.use(onError);

  const server = relay.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', resolve);
  });
  host = '127.0.0.1:' + (server.address() as AddressInfo).port;
  return {
    connection: { url: 'http://' + host, token },
    close: () => new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
