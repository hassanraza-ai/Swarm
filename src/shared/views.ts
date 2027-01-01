import type { DepartmentReceipt } from './departments.js';
import type { AdapterManifest, AgentMode, EmployeeSnapshot, Commit, Mode, Plan, ProjectSetup, Question, Registration, TownHallPost } from './protocol.js';

export interface CompanyControl {
  keep?: { id: string; name: string; generation: number };
  version: number;
  paused: boolean;
  active: number;
  queued: number;
  publishing: number;
}

export type Phase =
  | 'planning' | 'owner_input' | 'review' | 'executing' | 'verifying'
  | 'delivered' | 'blocked' | 'cancelled';

export interface ProjectSummary {
  generation?: number;
  id: string;
  name: string;
  repository: string;
  phase: Phase;
  packagePath?: string;
  budget?: { attempts: number; minutes: number; used: number; held: number };
  blocker?: { label: string; count: number; affected: number; employeeId?: string; taskKey?: string };
  updatedAt: string;
}

export interface RunnerView extends Registration {
  control?: { paused: boolean; version: number };
  id: string;
  lastSeen: string;
  revoked: boolean;
}

export interface JobView {
  id: string;
  generation: number;
  label: string;
  mode: Mode;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  attempt: number;
  runnerId: string;
  adapter: string | null;
  taskId: string | null;
  error: string | null;
  result: unknown;
  input?: unknown;
}

export interface ThreadView {
  recoveryId?: string | null;
  reviewAttempt?: number | null;
  retryAt?: string | null;
  id: string;
  taskId: string;
  repository: string;
  issue: number | null;
  state: 'queued' | 'working' | 'posted' | 'uncertain' | 'reconcile' | 'confirmed';
}
export interface ApprovalStaff {
  revisionId: string;
  assignments: (EmployeeSnapshot & { roleId: string })[];
  reviewer?: EmployeeSnapshot & { runnerId: string; adapter: string };
}

export interface ProjectView {
  previousApproval?: ApprovalStaff;
  meetings?: import('./meetings.js').MeetingView[];
  reviewer?: ApprovalStaff['reviewer'];
  threads?: ThreadView[];
  project: ProjectSummary & {
    setup: ProjectSetup;
    base: string | null;
    generation: number;
    question: Question | null;
    questionJob: string | null;
    decisions: { question: string; answer: string }[];
    delivery: { url: string | null; branch?: string; applied?: boolean; sha: string; base: string; checks: string[] } | null;
  };
  assignments?: ApprovalStaff['assignments'];
  discussion: TownHallPost[];
  revisions: { id: string; generation: number; number: number; plan: Plan; approved: boolean;
    department?: DepartmentReceipt; createdAt: string }[];
  jobs: JobView[];
  events: { id: string; generation: number; message: string; createdAt: string }[];
}

export type TaskCommit = Commit;

type AttemptSource = { runnerId: string; adapter: string; mode: AgentMode };
export type Metric = { value: number; reports: number };
export type ReportedUsage = { tokens?: Metric; requests?: Metric; estimateUsd?: Metric };

export interface RunUsage {
  generation: number;
  total: number;
  groups: (AttemptSource & {
    metrics?: ReportedUsage; provider?: AdapterManifest['provider']; used: number; repeats: number;
  })[];
  page: number;
  pages: number;
  attempts: (AttemptSource & {
    jobId: string; attempt: number; employee: string | null; taskId: string | null;
    startedAt: string; deadline: string; metrics?: ReportedUsage;
  })[];
}

export interface UsageTotals {
  used: number;
  repeats: number;
  metrics?: ReportedUsage;
}

export interface CompanyUsage extends UsageTotals {
  rooms: (UsageTotals & { id: string; name: string; generation: number; limit: number | null })[];
  providers: (UsageTotals & { provider: AdapterManifest['provider'] | null })[];
  employees: (UsageTotals & { employeeId: string | null })[];
}
