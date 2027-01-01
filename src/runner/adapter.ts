import type { Progress } from '../shared/metering.js';
import { isDeepStrictEqual } from 'node:util';
import { runOpenCode } from './opencode.js';
import { runGemini } from './gemini.js';
import { runClaude } from './claude.js';
import { fileURLToPath } from 'node:url';
import { adapterEvent, resultSchemas, type AdapterJob, type TownHallMessage } from '../shared/protocol.js';
import { manifest, type Adapter } from './config.js';
import { checked, isolatedEnvironment } from './process.js';

export async function runAdapter(adapter: Adapter, job: AdapterJob, signal: AbortSignal,
  progress: Progress, postMessage?: (message: TownHallMessage) => void) {
  if (job.expectedManifest ? !isDeepStrictEqual(job.expectedManifest, manifest(adapter))
    : 'builtin' in adapter && ['gemini', 'claude', 'opencode'].includes(adapter.builtin)) {
    throw new Error('Adapter does not match registration. Check the runner configuration and pair again.');
  }
  if ('builtin' in adapter && adapter.builtin === 'opencode') return runOpenCode(adapter, job, signal, progress);
  if ('builtin' in adapter && adapter.builtin === 'gemini') return runGemini(adapter, job, signal, progress);
  if ('builtin' in adapter && adapter.builtin === 'claude') {
    return runClaude(job, adapter.maxBudgetUsd, signal, progress);
  }
  const builtin = 'builtin' in adapter;
  const executable = builtin ? process.execPath : adapter.command;
  const args = builtin ? [fileURLToPath(new URL('./' + adapter.builtin + '.js', import.meta.url))] : adapter.args;
  let pending = '';
  let count = 0;
  let failure: unknown;
  let result: unknown;
  let finished = false;
  const read = (line: string) => {
    if (!line.trim() || failure) return;
    try {
      const event = adapterEvent.parse(JSON.parse(line));
      if (finished) throw new Error('Adapter returned data after its final result');
      if (event.type === 'result') {
        finished = true;
        result = event.result;
      } else if (count++ < 100) {
        if (event.type === 'message') postMessage?.({ text: event.text, replyTo: event.replyTo });
        else progress(event.message);
      }
    } catch (error) {
      failure = error;
    }
  };
  await checked(executable, args, adapter.name + ' adapter', {
    cwd: job.workspace, env: isolatedEnvironment(), signal, input: JSON.stringify(job) + '\n',
    onStdout(chunk) {
      pending += chunk;
      if (pending.length > 2_000_000) {
        failure = new Error('Adapter emitted an oversized record');
        pending = '';
      }
      let next = pending.indexOf('\n');
      while (next >= 0) {
        read(pending.slice(0, next));
        pending = pending.slice(next + 1);
        next = pending.indexOf('\n');
      }
    },
  });
  read(pending);
  if (failure) throw new Error('Invalid adapter output · ' + String(failure).slice(0, 500));
  if (!finished) throw new Error('Adapter exited without a final result');
  return resultSchemas[job.mode].parse(result);
}
