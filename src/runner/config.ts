import { z } from 'zod';
import { agentModes, capability, runnerRegistration } from '../shared/protocol.js';

const builtIn = z.object({ name: capability.shape.name, builtin: z.enum(['codex', 'reference']) });
const external = capability.extend({ command: z.string().min(1), args: z.array(z.string()).default([]) });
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
  adapters: z.array(z.union([builtIn, external])).min(1).max(24),
});
export type Config = z.infer<typeof configSchema>;
export type Adapter = Config['adapters'][number];

export function registration(config: Config) {
  return runnerRegistration.parse({
    timed: true, name: config.name, slots: config.slots, publisher: config.publisher,
    adapters: config.adapters.map(adapter => ({
      name: adapter.name, modes: 'builtin' in adapter ? [...agentModes] : adapter.modes,
    })),
  });
}
