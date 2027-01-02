import { useLayoutEffect, useRef, useState } from 'react';
import { discussionPageSize, type DiscussionPage } from '../shared/discussion-history.js';
import type { TownHallPost } from '../shared/protocol.js';
import { api } from './mobile.js';
import { createReader } from './poll.js';
import './discussion-history.css';

export function DiscussionHistory({ project, posts, close }: {
  project: string; posts: TownHallPost[]; close: () => void;
}) {
  // Pin the window once. The live feed may roll forward while this dialog
  // is open. Keep IDs for navigation and only one page of message bodies.
  const [positions, setPositions] = useState(() => posts.map(post => post.id).reverse()
    .filter((_, i) => i % discussionPageSize === 0));
  const [index, select] = useState(0);
  const [page, show] = useState<DiscussionPage>();
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const through = positions[index];
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useLayoutEffect(() => {
    show(undefined);
    fail(false);
    const path = '/projects/' + project + '/town-hall/history?through=' + encodeURIComponent(through);
    const reader = createReader(signal => api<DiscussionPage>(path, undefined, signal), result => {
      show(result);
      const next = result.older;
      if (next) setPositions(ids => ids.length === index + 1 ? [...ids, next] : ids);
    }, () => fail(true));
    void reader.refresh();
    return reader.stop;
  }, [project, through, index, attempt]);
  useLayoutEffect(() => {
    if (page && list.current) list.current.scrollTop = 0;
  }, [page]);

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
    {failed ? <p className="error" role="alert">Could not load these posts. <button className="text-link"
      onClick={() => retry(n => n + 1)}>Retry</button></p> : !page ? <p role="status">Loading discussion…</p> : <>
      <small role="status">Page {index + 1} · {page.posts.length} {page.posts.length === 1 ? 'post' : 'posts'}
        {!page.older && ' · Start of discussion'}</small>
      <div ref={list} className="history-posts" tabIndex={0} role="region" aria-label="Archived posts">
        {page.posts.map(post => <article key={post.id}>
          <strong>{post.author}</strong> · {post.role}
          <small>Run {post.generation} · <time dateTime={post.createdAt}>{new Date(post.createdAt).toLocaleString()}</time>
            {post.meetingId && ' · Meeting record'}{post.replyTo && ' · Reply'}</small>
          <p className="preserve">{post.text}</p>
        </article>)}
      </div>
    </>}
  </dialog>;
}
