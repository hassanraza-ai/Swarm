export type Format = 'report' | 'design' | 'dataset';
export type Deliverable = {
  projectId: string; id: string; generation: number; revision: number; latest: number; format: Format;
  title: string; content: string; criteria: string; digest: string;
  author: string; createdAt: string;
  source?: { post: string; author: string; role: string };
  acceptance?: { by: string; evidence: string; at: string };
};
export type DeliverablePage = { generation: number; items: Deliverable[]; more: boolean };
export const pageSize = 8;
