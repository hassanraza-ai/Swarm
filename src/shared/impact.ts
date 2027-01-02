import type { JobView, ProjectSummary, CompanyControl } from './views.js';

export function kept(state: Pick<CompanyControl, 'keep'>, room: { id: string; generation?: number }) {
  return state.keep?.id === room.id && state.keep.generation === room.generation;
}

export function interrupted(preview: ControlPreview) {
  return preview.rooms.reduce((total, room) => total +
    (kept(preview, room) ? 0 : room.jobs.filter(job => job.status === 'running').length), 0);
}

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
  selective?: boolean;
  rooms: RoomImpact[];
  preview: string;
}

export interface RunnerPreview {
  runnerId: string;
  paused: boolean;
  version: number;
  active: number;
  queued: number;
  preview: string;
  rooms: (RoomImpact & { companyHold: boolean })[];
}

export type EmployeeAssignment = Pick<JobView, 'id' | 'label' | 'mode' | 'runnerId' | 'attempt' | 'adapter' | 'generation'> & {
  projectId: string;
  projectName: string;
  transfers: number;
  status: 'running' | 'queued';
};

export interface EmployeePreview {
  employeeId: string;
  paused: boolean;
  assignments: EmployeeAssignment[];
  preview: string;
}
