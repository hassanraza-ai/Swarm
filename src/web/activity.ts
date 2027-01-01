import { useEffect } from 'react';
import { api } from './mobile.js';
import { createReader, workflowChanged } from './poll.js';

// One lightweight request per visible workspace, independent of open panels.
// Hold onto our own cursor across workspace refreshes. A fresh workspace can
// arrive while the board is still showing data from before the same change.
export function useActivity(initial?: string) {
  const enabled = !!initial;
  useEffect(() => {
    if (!enabled) return;
    let current = initial;
    const reader = createReader(
      signal => api<{ marker: string }>('/workspace/activity', undefined, signal),
      ({ marker }) => {
        if (typeof marker === 'string' && marker && marker !== current) {
          current = marker;
          window.dispatchEvent(new Event(workflowChanged));
        }
      },
      // Regular reads still check access and report stale data during outages.
      () => {}, 4000);
    const timer = setInterval(() => {
      if (!document.hidden && navigator.onLine) void reader.refresh(false);
    }, 1000);
    return () => { clearInterval(timer); reader.stop(); };
  }, [enabled]);
}
