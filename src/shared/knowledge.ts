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
