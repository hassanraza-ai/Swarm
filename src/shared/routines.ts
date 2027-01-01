export interface Routine {
  version: string;
  generation: number;
  days: 1 | 7;
  remaining: number;
  due: string;
  state: 'active' | 'finished' | 'stopped' | 'changed' | 'unavailable';
}
export interface RoutineView {
  generation: number;
  eligible: boolean;
  routine?: Routine;
}
