// Discussion is the latest window in the coordinator's committed order.
// undefined means no visit yet. null records a visit to an empty feed.
export function unreadPosts(posts: { id: string }[], through?: string | null) {
  if (!posts.length || through === undefined) return;
  const start = through === null ? 0 : posts.findIndex(post => post.id === through) + 1;
  if (start === posts.length) return;
  const gap = start === 0 && (through !== null || posts.length >= 150);
  return { first: posts[start].id, count: posts.length - start, gap };
}
