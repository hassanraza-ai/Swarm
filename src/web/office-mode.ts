import { useCallback, useState } from 'react';

type Hints = {
  hardwareConcurrency?: number;
  deviceMemory?: number;
  connection?: { saveData?: boolean; effectiveType?: string };
};
export function preferDesks({ connection, hardwareConcurrency, deviceMemory }: Hints) {
  return !!connection?.saveData || ['slow-2g', '2g'].includes(connection?.effectiveType ?? '') ||
    (hardwareConcurrency ?? Infinity) <= 2 || (deviceMemory ?? Infinity) <= 2;
}

type Mode = 'auto' | '2d' | '3d';
const key = 'swarm-office-mode';
let preference: Mode | undefined;
// Avoid recreating a failing context every time the user returns to a room.
// A manual retry or a full page reload gives the renderer another chance.
let unavailable = false;
function initialMode(): Mode {
  if (preference) return preference;
  try {
    const saved = sessionStorage.getItem(key);
    if (saved === '2d' || saved === '3d') return saved;
  } catch { /* Browser storage may be disabled. */ }
  return 'auto';
}

export function useOfficeMode() {
  const [mode, setMode] = useState(initialMode);
  const [lowPower] = useState(() => preferDesks(navigator));
  const [failed, setFailed] = useState(unavailable);
  const [ready, setReady] = useState(false);
  const showScene = !failed && (mode === '3d' || (mode === 'auto' && !lowPower));
  const fail = useCallback(() => {
    unavailable = true;
    setFailed(true);
    setReady(false);
  }, []);
  function choose(value: Mode) {
    unavailable = false;
    setFailed(false);
    if (value === '2d' || (value === 'auto' && lowPower)) setReady(false);
    preference = value;
    setMode(value);
    try { sessionStorage.setItem(key, value); } catch { /* Retain the in-memory choice. */ }
  }
  return { mode, showScene, failed, ready: showScene && ready, setReady, choose, fail };
}
