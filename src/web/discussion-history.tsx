import { useLayoutEffect, useRef, useState } from 'react';
import { discussionPageSize, type DiscussionPage } from '../shared/discussion-history.js';
import type { TownHallPost } from '../shared/protocol.js';
import { api } from './mobile.js';
import { createReader } from './poll.js';
import './discussion-history.css';

function useDiscussionPage(project: string, through: string) {
  const [result, show] = useState<DiscussionPage | null>();
  const [attempt, retry] = useState(0);
  useLayoutEffect(() => {
    show(undefined);
    const path = '/projects/' + project + '/town-hall/history?through=' + encodeURIComponent(through);
    const reader = createReader(signal => api<DiscussionPage>(path, undefined, signal),
      data => show(data?.posts?.[0]?.id === through ? data : null), () => show(null));
    void reader.refresh();
    return reader.stop;
  }, [project, through, attempt]);
  const notice = result === null ? <p className="error" role="alert">Could not load these posts. <button className="text-link"
    onClick={() => retry(n => n + 1)}>Retry</button></p> : !result ? <p role="status">Loading discussion…</p> : null;
  return { page: result?.posts[0].id === through ? result : undefined, notice };
}

function Entry({ post, open }: { post: TownHallPost; open?: (id: string) => void }) {
  const parent = post.replyTo;
  return <article>
    <strong>{post.author}</strong> · {post.role}
    <small>Run {post.generation} · <time dateTime={post.createdAt}>{new Date(post.createdAt).toLocaleString()}</time>
      {post.meetingId && ' · Meeting record'}{parent && ' · Reply'}</small>
    <p className="preserve">{post.text}</p>
    {parent && open && <button className="text-link" aria-haspopup="dialog" onClick={() => open(parent)}>View original post</button>}
  </article>;
}

export function ReplyContext({ project, parent, close }: {
  project: string; parent: string; close: () => void;
}) {
  const [trail, setTrail] = useState([parent]);
  const { page, notice } = useDiscussionPage(project, trail[trail.length - 1]);
  const post = page?.posts[0];
  const next = post?.replyTo;
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useLayoutEffect(() => { heading.current?.focus(); }, [trail]);
  return <dialog ref={dialog} aria-labelledby="original-title" className="review-sheet discussion-history" onClose={close}>
    <header className="section-head">
      <h2 id="original-title" tabIndex={-1} ref={heading}>Original post</h2>
      <button className="button secondary" onClick={() => dialog.current?.close()}>Close</button>
    </header>
    <div className="inline wrap">
      {trail.length > 1 && <button className="button secondary"
        onClick={() => setTrail(trail.slice(0, -1))}>Back to reply</button>}
      {next && !trail.includes(next) && <button className="button secondary"
        onClick={() => setTrail([...trail, next])}>Earlier post</button>}
    </div>
    {notice}
    {post && <div className="history-posts" tabIndex={0} role="region" aria-label="Original message">
      <Entry post={post}/>
    </div>}
  </dialog>;
}

export function DiscussionHistory({ project, posts, close, open }: {
  project: string; posts: TownHallPost[]; close: () => void; open: (id: string) => void;
}) {
  // Keep the boundaries fixed as new messages arrive in the live feed.
  const [positions, setPositions] = useState(() => posts.map(post => post.id).reverse()
    .filter((_, i) => i % discussionPageSize === 0));
  const [index, select] = useState(0);
  const { page, notice } = useDiscussionPage(project, positions[index]);
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useLayoutEffect(() => {
    if (page && list.current) list.current.scrollTop = 0;
    const next = page?.older;
    if (next) setPositions(ids => ids.length === index + 1 ? [...ids, next] : ids);
  }, [page, index]);

  return <dialog ref={dialog} aria-labelledby="discussion-title" className="review-sheet discussion-history" onClose={close}>
    <header className="section-head">
      <h2 id="discussion-title">Town Hall history</h2>
      <button className="button secondary" onClick={() => dialog.current?.close()}>Close</button>
    </header>
    <p>Newest first. Reopen history for newer posts.</p>
    <div className="history-controls">
      <button className="button secondary" disabled={!index} onClick={() => select(index - 1)}>Newer</button>
      <select value={index} aria-label="Discussion page" onChange={event => select(Number(event.target.value))}>
        {positions.map((id, i) => <option key={id} value={i}>Page {i + 1}</option>)}
      </select>
      <button className="button secondary" disabled={index + 1 >= positions.length}
        onClick={() => select(index + 1)}>Older</button>
    </div>
    {notice}
    {page && <>
      <small role="status">Page {index + 1} · {page.posts.length} {page.posts.length === 1 ? 'post' : 'posts'}
        {!page.older && ' · Start of discussion'}</small>
      <div ref={list} className="history-posts" tabIndex={0} role="region" aria-label="Archived posts">
        {page.posts.map(post => <Entry key={post.id} post={post} open={open}/>)}
      </div>
    </>}
  </dialog>;
}
