import type { JobView, ProjectSummary, CompanyControl } from './views.js';

export interface RoomImpact {
  id: string;
  name: string;
  generation: number;
  budget?: Pick<NonNullable<ProjectSummary['budget']>, 'attempts' | 'minutes' | 'used'>;
  jobs: (Pick<JobView, 'id' | 'label' | 'runnerId' | 'attempt' | 'adapter'> &
    { status: 'queued' | 'running'; employeeId: string | null; employee: string | null })[];
  threads: { id: string; task: string; generation: number; state: 'queued' | 'working' | 'reconcile' }[];
}

export interface ControlPreview extends CompanyControl {
  rooms: RoomImpact[];
  preview: string;
}
