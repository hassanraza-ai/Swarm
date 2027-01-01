import { Component, lazy, Suspense, useLayoutEffect, useRef, type ComponentType } from 'react';
import type { useOfficeMode } from './office-mode.js';

export function withSceneFallback<P extends { fail: () => void }>(load: () => Promise<{ default: ComponentType<P> }>) {
  return class SceneBoundary extends Component<P, { failed: boolean }> {
    Scene = lazy(load);
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch() { this.props.fail(); }
    render() {
      return this.state.failed ? null : <Suspense fallback={<p role="status">Opening the office…</p>}>
        <this.Scene {...this.props}/>
      </Suspense>;
    }
  };
}

export function useSceneHost(fail: () => void) {
  const stage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = stage.current!;
    // Context loss does not bubble and is not a React render exception.
    element.addEventListener('webglcontextlost', fail, true);
    return () => element.removeEventListener('webglcontextlost', fail, true);
  }, [fail]);
  return stage;
}

export function ViewControls({ display, lobby = false }: { display: ReturnType<typeof useOfficeMode>; lobby?: boolean }) {
  const labels = { auto: 'Auto', '2d': lobby ? '2D list' : '2D desks', '3d': lobby ? '3D floor' : '3D room' };
  return <div className="view-controls">
    <div role="group" aria-label={lobby ? 'Headquarters view' : 'Office view'}>
      {(['auto', '2d', '3d'] as const).map(mode => <button key={mode}
        aria-pressed={display.mode === mode} onClick={() => display.choose(mode)}>
        {labels[mode]}
      </button>)}
    </div>
    {display.failed ? <span role="status">3D is unavailable. Choose {labels['3d']} to retry.</span>
      : !display.showScene && display.mode === 'auto' && <span>Saving data and graphics resources</span>}
  </div>;
}
