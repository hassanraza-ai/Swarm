export interface WikiDraft {
  title: string;
  body: string;
  source: string;
  expiresAt: string;
}

export interface WikiPage extends WikiDraft {
  projectId: string;
  id: string;
  revision: number;
  generation: number;
  owner: string;
  updatedAt: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  status: 'verified' | 'proposal' | 'outdated' | 'expired';
}

export interface WikiResults {
  generation: number;
  pages: WikiPage[];
  more: boolean;
}

export interface WikiRecipient {
  job: string;
  scope: string;
  mode: 'implement' | 'review';
  task: string;
  label: string;
  employee: string;
  employeeId: string;
  runner: string;
  runnerId: string;
  adapter: string;
  provider: string;
  attempt: number;
  submission?: string;
  pending?: { id: string; revision: number; active: boolean };
}

export interface WikiSharing {
  generation: number;
  recipients: WikiRecipient[];
}
