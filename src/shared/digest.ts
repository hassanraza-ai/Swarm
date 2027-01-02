import type { Phase, UsageTotals } from './views.js';

export type DigestRoom = UsageTotals & {
  id: string; name: string; phase: Phase; generation: number;
  decision?: 'answer' | 'approve' | 'unblock' | 'budget';
  deliveries: number; accepted: number; blockedMs: number;
  incomplete: boolean; tracked: boolean;
};

export type DailyDigest = UsageTotals & {
  start: string; end: string; rooms: DigestRoom[];
};
