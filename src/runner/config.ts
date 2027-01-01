import { z } from 'zod';
import { agentModes, capability, geminiOptions, openCodeOptions, runnerRegistration, type AdapterManifest } from '../shared/protocol.js';

const builtIn = z.strictObject({ name: capability.shape.name, builtin: z.enum(['codex', 'reference']) });
const claude = z.strictObject({
  name: capability.shape.name, builtin: z.literal('claude'),
  maxBudgetUsd: z.number().min(0.01).max(10000),
});
const gemini = geminiOptions.extend({ name: capability.shape.name, builtin: z.literal('gemini') }).strict();
const opencode = openCodeOptions.extend({ name: capability.shape.name, builtin: z.literal('opencode') }).strict();
const external = capability.omit({ manifest: true }).extend({
  command: z.string().min(1), args: z.array(z.string()).default([]),
}).strict();
export const configSchema = z.object({
  server: z.url().refine(value => {
    const url = new URL(value);
    return url.origin === value.replace(/\/$/, '') && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)));
  }, 'Use an HTTPS origin or a loopback HTTP origin'),
  name: runnerRegistration.shape.name,
  slots: runnerRegistration.shape.slots.default(1),
  publisher: z.boolean().default(false),
  workRoot: z.string().min(1).default('work'),
  adapters: z.array(z.union([builtIn, claude, gemini, opencode, external])).min(1).max(24),
});
export type Config = z.infer<typeof configSchema>;
export type Adapter = Config['adapters'][number];

export function manifest(adapter: Adapter): AdapterManifest {
  const provider = 'builtin' in adapter ? adapter.builtin : 'process';
  return {
    version: 1, provider, start: 'process', prompt: 'stdin', cancellation: 'process-tree',
    stream: provider === 'process' ? 'events' : 'status', resume: false, structured: true,
    permissions: ['claude', 'gemini', 'opencode'].includes(provider) ? 'restricted-files' : provider === 'codex' ? 'codex-sandbox' : 'trusted-process',
    discussion: provider === 'codex' || provider === 'process' ? 'live' : 'snapshot',
    artifacts: 'worktree',
    usage: ['gemini', 'opencode'].includes(provider) ? 'tokens' : provider === 'claude' ? 'estimate' : provider === 'reference' ? 'offline' : 'unknown',
    ...('maxTurns' in adapter ? { gemini: geminiOptions.parse(adapter) } : {}),
    ...('maxRequests' in adapter ? { opencode: openCodeOptions.parse(adapter) } : {}),
    ...('maxBudgetUsd' in adapter ? { maxBudgetUsd: adapter.maxBudgetUsd } : {}),
  };
}

export function registration(config: Config) {
  return runnerRegistration.parse({
    timed: true, name: config.name, slots: config.slots, publisher: config.publisher,
    adapters: config.adapters.map(adapter => ({
      name: adapter.name, manifest: manifest(adapter), modes: 'builtin' in adapter ? [...agentModes] : adapter.modes,
    })),
  });
}
