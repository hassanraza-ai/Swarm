import { measurement, type Measurement, type Progress } from '../shared/metering.js';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { Config } from './config.js';
import { perform } from './git.js';
import { startTownHall } from './town-hall.js';
import { runnerJob, type TownHallMessage } from '../shared/protocol.js';

const claimSchema = z.object({ job: runnerJob, lease: z.string(), leaseSeconds: z.number().positive() }).nullable();
type Claim = NonNullable<z.infer<typeof claimSchema>>;

class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export async function post(config: Config, path: string, body: object, token?: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(config.server.replace(/\/$/, '') + '/api/v1/runner/' + path, {
    method: 'POST', redirect: 'error', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
  });
  const data = await response.json();
  if (!response.ok) throw new ApiError(response.status, data.error ?? 'Runner request failed');
  return data;
}

async function runClaim(config: Config, auth: string, claim: Claim, shutdown: AbortSignal) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, shutdown]);
  const endpoint = 'jobs/' + claim.job.id + '/';
  const lease = claim.lease;
  let timer: NodeJS.Timeout | undefined;
  let renewing: Promise<void> | null = null;
  const startWatchdog = (from: number, seconds = claim.leaseSeconds) => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error('Job lease expired')),
      Math.max(0, from + (seconds - 5) * 1000 - Date.now()));
  };
  const renew = async () => {
    signal.throwIfAborted();
    if (!renewing) {
      const started = Date.now();
      renewing = post(config, endpoint + 'heartbeat', { lease }, auth, signal).then(response => {
        const { leaseSeconds } = z.object({ leaseSeconds: z.number().positive().optional() }).parse(response);
        // Older coordinators return only {ok:true}. A timed attempt can shorten each renewal.
        const seconds = Math.min(claim.leaseSeconds, leaseSeconds ?? claim.leaseSeconds);
        if (started + (seconds - 5) * 1000 <= Date.now()) {
          controller.abort(new Error('Job lease expired'));
          signal.throwIfAborted();
        }
        startWatchdog(started, seconds);
      }).catch(error => {
        if (error instanceof ApiError && [401, 409].includes(error.status)) controller.abort(error);
        throw error;
      }).finally(() => { renewing = null; });
    }
    await renewing;
  };
  startWatchdog(Date.now() - 8000);
  const heartbeat = setInterval(() => void renew().catch(() => {}), 12_000);
  let events = Promise.resolve();
  let usage: Measurement | undefined;
  const progress: Progress = (text, metrics) => {
    if (metrics) usage = measurement.safeParse(metrics).data;
    events = events.then(async () => {
      if (!signal.aborted) await post(config, endpoint + 'event', { lease, text: text.slice(0, 220) }, auth, signal);
    }).catch(() => {});
  };
  const postMessage = (message: TownHallMessage) => {
    events = events.then(async () => {
      if (!signal.aborted) await post(config, endpoint + 'message', { lease, ...message }, auth, signal);
    }).catch(error => { console.error('Could not post Town Hall message', String(error)); });
  };
  const finish = async (result: { ok: true; result: unknown } | { ok: false; error: string }) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await post(config, endpoint + 'complete', { lease, ...result, usage }, auth, signal);
        return;
      } catch (error) {
        if (error instanceof ApiError || attempt === 2) throw error;
        await delay(1000, undefined, { signal });
      }
    }
  };

  let townHall: Awaited<ReturnType<typeof startTownHall>> | undefined;
  try {
    await renew();
    if (claim.job.liveDiscussion && claim.job.adapter) {
      townHall = await startTownHall({
        read: (after, signal) => post(config, endpoint + 'discussion', { lease, after }, auth, signal),
        post: (message, signal) => post(config, endpoint + 'message', { lease, ...message }, auth, signal),
      }, signal);
    }
    const result = await perform(claim.job, config, {
      signal, confirmLease: renew, progress, postMessage, townHall: townHall?.connection,
    });
    await events;
    await finish({ ok: true, result });
    console.log('Completed ' + claim.job.label);
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 4000) : 'Job failed';
    const stale = error instanceof ApiError && [401, 409].includes(error.status);
    if (!signal.aborted && !stale) {
      try { await finish({ ok: false, error: reason }); }
      catch (failure) { console.error('Could not report failure', String(failure)); }
    }
    console.error(claim.job.label + ' · ' + reason);
  } finally {
    clearInterval(heartbeat);
    clearTimeout(timer);
    controller.abort();
    await townHall?.close();
  }
}

export async function poll(config: Config, token: string, signal: AbortSignal) {
  const running = new Set<Promise<void>>();
  let wake = new AbortController();
  console.log(config.name + ' polling ' + config.server + ' with ' + config.slots + ' slot(s)');
  try {
    while (!signal.aborted) {
      if (running.size < config.slots) {
        try {
          const claim = claimSchema.parse(await post(config, 'claim', {}, token, signal));
          if (claim) {
            const promise = runClaim(config, token, claim, signal)
              .catch(error => console.error('Could not close assignment', String(error)))
              .finally(() => { running.delete(promise); wake.abort(); });
            running.add(promise);
            // Fill remaining slots immediately. The server enforces employee capacity.
            continue;
          }
        } catch (error) {
          if (error instanceof ApiError && error.status === 401) {
            throw error;
          }
          if (!signal.aborted) console.error('Claim failed', String(error));
        }
      }
      // Wake as soon as a slot clears or a dependency completes on this PC.
      await delay(2000, undefined, { signal: AbortSignal.any([signal, wake.signal]) }).catch(() => {});
      wake = new AbortController();
    }
  } finally {
    await Promise.allSettled(running);
  }
}
