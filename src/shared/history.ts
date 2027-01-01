import type { JobView, Phase, ProjectView } from './views.js';

// Frozen operational data only. Never copy job input, output, logs, lease
// credentials, or the current roster into an old checkpoint.
export interface Checkpoint {
  phase: Phase;
  base: string | null;
  delivered: string | null;
  revision?: { number: number; approved: boolean };
  jobs: (Pick<JobView, 'id' | 'mode' | 'label' | 'taskId' | 'attempt' | 'adapter' | 'runnerId' | 'status'> &
    { employee: string | null; sha: string | null })[];
}

export interface HistoryPage {
  events: (ProjectView['events'][number] & { boundary?: string; frame?: string })[];
  checkpoints: Record<string, Checkpoint>;
  before?: string;
}
