import { useLayoutEffect, useRef, useState } from 'react';

export const workflowChanged = 'swarm:workflow-changed';

// A manual refresh supersedes any older poll. An unresponsive request must
// neither block the next poll nor replace a newer snapshot when it returns.
export function createReader<T>(read: (signal: AbortSignal) => Promise<T>,
  accept: (data: T) => void, fail: (error: unknown) => void, timeout = 10_000) {
  let pending: AbortController | undefined;
  let stopped = false;
  let dirty = false;
  function cancel() {
    pending?.abort();
    pending = undefined;
    dirty = false;
  }
  async function refresh(force = true) {
    if (stopped || (!force && pending)) return;
    cancel();
    const request = pending = new AbortController();
    const { signal } = request;
    const timer = setTimeout(() => {
      if (!signal.aborted) {
        cancel();
        fail(new Error('Refresh timed out'));
      }
    }, timeout);
    try {
      const aborted = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      const data = await Promise.race([read(signal), aborted]);
      if (!signal.aborted) accept(data);
    } catch (error) {
      if (!signal.aborted) fail(error);
    } finally {
      clearTimeout(timer);
      if (pending === request) {
        const again = dirty;
        cancel();
        if (again) void refresh(false);
      }
    }
  }
  return {
    refresh,
    // Avoid starving a slow view when several commits land during a read.
    invalidate() {
      if (pending) dirty = true;
      else void refresh(false);
    },
    offline() {
      if (stopped) return;
      cancel();
      fail(new Error('Offline'));
    },
    stop() { stopped = true; cancel(); },
  };
}

// The key identifies the data source. Cleanup invalidates callbacks on a room
// switch or sign-out, including callbacks that have already parsed a response.
export function usePoll<T>(key: string | undefined, interval: number,
  read: (signal: AbortSignal) => Promise<T>, accept: (data: T) => void, onError?: (error: unknown) => void,
  watch?: 'activity') {
  const [loaded, setLoaded] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const current = useRef<{ key: string; refresh: () => Promise<void> } | null>(null);
  useLayoutEffect(() => {
    setLoaded(undefined);
    setFailure(undefined);
    if (!key) return;
    const reader = createReader(read, data => {
      setFailure(undefined);
      setLoaded(key);
      accept(data);
    }, error => {
      setFailure(key);
      onError?.(error);
    });
    current.current = { key, refresh: reader.refresh };
    const tick = () => void reader.refresh(false);
    const reconnect = () => void reader.refresh();
    const wake = () => { if (!document.hidden) reconnect(); };
    const timer = setInterval(tick, interval);
    if (watch) window.addEventListener(workflowChanged, reader.invalidate);
    window.addEventListener('offline', reader.offline);
    window.addEventListener('online', reconnect);
    document.addEventListener('visibilitychange', wake);
    tick();
    return () => {
      current.current = null;
      reader.stop();
      if (watch) window.removeEventListener(workflowChanged, reader.invalidate);
      clearInterval(timer);
      window.removeEventListener('offline', reader.offline);
      window.removeEventListener('online', reconnect);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [key, interval, watch]);
  return {
    loaded: !!key && loaded === key,
    stale: !!key && failure === key,
    async refresh() { if (current.current?.key === key) await current.current?.refresh(); },
  };
}
