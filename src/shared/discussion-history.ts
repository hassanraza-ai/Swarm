import type { TownHallPost } from './protocol.js';

export const discussionPageSize = 25;
export interface DiscussionPage {
  posts: TownHallPost[];
  older: string | null;
}
