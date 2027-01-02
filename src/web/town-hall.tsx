import { DiscussionHistory, ReplyContext } from './discussion-history.js';
import { native } from './mobile.js';
import { unreadPosts } from './reading.js';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { OwnerMessage, Plan } from '../shared/protocol.js';
import type { ProjectView, RunnerView } from '../shared/views.js';

import type { RoomState, RoomUpdate } from './rooms.js';

type Project = ProjectView['project'];

const initials = (name: string) => name.split(/[\s-]+/).slice(0, 2).map(word => word[0]?.toUpperCase()).join('');
const clock = (date: string) => new Date(date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const excerpt = (text: string) => text.replace(/\s+/g, ' ').slice(0, 110);
const connected = (runner?: RunnerView) =>
  Boolean(runner && !runner.revoked && Date.now() - Date.parse(runner.lastSeen) < 60_000);

function messageText(text: string) {
  const parts = [];
  let end = 0;
  for (const token of text.matchAll(/\[([^\]\n]+)\]\(([^)\s]+)\)|`([^`\n]+)`/g)) {
    parts.push(text.slice(end, token.index));
    if (token[3]) parts.push(<code key={token.index}>{token[3]}</code>);
    else if (URL.canParse(token[2]) && new URL(token[2]).protocol === 'https:') {
      parts.push(<a key={token.index} href={token[2]} target="_blank" rel="noreferrer">{token[1]}</a>);
    } else parts.push(<code key={token.index}>{token[1]}</code>);
    end = token.index + token[0].length;
  }
  parts.push(text.slice(end));
  return parts;
}

function RunnerLabel({ runner, adapter }: { runner?: RunnerView; adapter: string }) {
  const available = connected(runner) && runner?.adapters.some(tool => tool.name === adapter);
  const label = runner ? runner.name + (available ? '' : connected(runner) ? ' (adapter unavailable)' : ' (offline)') : 'Runner unavailable';
  return <span className="person-runner">
    <i className={available ? 'online' : undefined} aria-hidden="true"/>
    {adapter} · {label}
  </span>;
}

export function TownHall({ view, plan, runners, onPost, onTeam, room, updateRoom }: {
  room: RoomState; updateRoom: (patch: RoomUpdate) => void;
  view: ProjectView; plan?: Plan; runners: RunnerView[];
  onPost: (message: OwnerMessage) => Promise<void>; onTeam: () => void;
}) {
  const isolated = !!view.project.setup.direct?.compare;
  const discussion = view.discussion ?? [];
  const { draft: text, reply } = room;
  function edit(patch: Partial<Pick<RoomState, 'draft' | 'reply'>>) {
    setError('');
    updateRoom({ ...patch, receipt: undefined });
  }
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const feed = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [original, showOriginal] = useState<string>();
  const [history, showHistory] = useState(false);
  const unread = unreadPosts(discussion, room.readThrough);
  const newest = discussion.at(-1)?.id ?? null;
  const mounted = useRef(false);
  const followsLatest = useRef(!unread && !room.readingAt);
  const restoredTop = useRef<number | undefined>(undefined);
  function jumpLatest() {
    const node = feed.current;
    if (!node) return;
    followsLatest.current = true;
    restoredTop.current = undefined;
    node.scrollTop = node.scrollHeight;
    if (room.readThrough !== newest || room.readingAt) updateRoom({ readThrough: newest, readingAt: undefined });
  }
  useLayoutEffect(() => {
    const node = feed.current;
    if (!node) return;
    if (!mounted.current) {
      mounted.current = true;
      const anchor = (room.readingAt && discussion.some(post => post.id === room.readingAt) && room.readingAt) || unread?.first;
      if (anchor) {
        const item = document.getElementById('post-' + anchor);
        if (item && node.contains(item)) {
          node.scrollTop += item.getBoundingClientRect().top - node.getBoundingClientRect().top;
          restoredTop.current = node.scrollTop;
        }
        return;
      }
      jumpLatest();
      return;
    }
    const bounds = node.getBoundingClientRect();
    if (original || history || document.hidden || bounds.top >= window.innerHeight || bounds.bottom <= 0) followsLatest.current = false;
    if (followsLatest.current) jumpLatest();
  }, [newest]);

  function rememberPosition(node: HTMLDivElement) {
    if (restoredTop.current === node.scrollTop) return;
    restoredTop.current = undefined;
    followsLatest.current = node.scrollHeight - node.clientHeight - node.scrollTop < 4;
    if (followsLatest.current) {
      jumpLatest();
      return;
    }
    const top = node.getBoundingClientRect().top;
    const items = node.querySelectorAll('.hall-message');
    const readingAt = discussion.find((_, i) => items[i]?.getBoundingClientRect().bottom > top + 1)?.id;
    if (readingAt !== room.readingAt) updateRoom({ readingAt });
  }

  const messages = new Map(discussion.map(post => [post.id, post]));
  const replied = reply ? messages.get(reply) : undefined;
  const projectLead = view.project.setup.lead;
  const runner = runners.find(item => item.id === projectLead.runnerId);
  const active = view.jobs.filter(job => job.generation === view.project.generation && job.status === 'running');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending || !text.trim()) return;
    setSending(true);
    setError('');
    try {
      const receipt = room.receipt ?? {
        id: crypto.randomUUID(), projectId: view.project.id, generation: view.project.generation,
      };
      updateRoom({ receipt });
      await onPost({ text: text.trim(), replyTo: reply, receipt });
      // Switching away and back can start another draft before this request returns.
      updateRoom(current => current.receipt?.id === receipt.id ? { draft: '', reply: null, receipt: undefined } : {});
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Message could not be sent');
    } finally { setSending(false); }
  }

  return <div className="hall-layout">
    <section className="hall-room" aria-labelledby="town-hall-heading">
      <header className="hall-room-header">
        <span className="hall-symbol" aria-hidden="true">#</span>
        <div><h2 id="town-hall-heading">Town Hall</h2><p>Project discussion and agent updates</p></div>
        <div className="hall-count">{discussion.length} {discussion.length === 1 ? 'post' : 'posts'}
          {!native && !!discussion.length && <button type="button" className="text-link" aria-haspopup="dialog"
            onClick={() => showHistory(true)}>History</button>}
        </div>
      </header>
      {history && <DiscussionHistory project={view.project.id} posts={discussion} open={showOriginal} close={() => showHistory(false)}/>}
      {original && <ReplyContext project={view.project.id} parent={original} close={() => showOriginal(undefined)}/>}
      {unread && <div className="hall-unread">
        <span role="status">{unread.gap ? 'Earlier posts may be outside this view. ' : ''}
          {unread.gap && 'At least '}{unread.count} unread {unread.count === 1 ? 'post' : 'posts'}</span>
        <button type="button" className="button secondary" onClick={() => {
          jumpLatest();
          feed.current?.focus();
        }}>Catch up</button>
      </div>}
      <div className="hall-feed" ref={feed} tabIndex={0} aria-label="Project discussion" role="region"
        onScroll={event => rememberPosition(event.currentTarget)}>
        {!discussion.length ? <div className="hall-empty"><strong>Start the discussion</strong>
          <p>{isolated ? 'Record a note here. Comparison assignments do not receive Town Hall messages.'
            : 'Post a question or update for the next agent to read when it picks up work.'}</p></div> :
          <ol className="hall-messages" aria-label="Town Hall messages">
            {discussion.map(post => {
              const replyTo = post.replyTo;
              const parent = replyTo ? messages.get(replyTo) : undefined;
              return <li key={post.id} id={'post-' + post.id} className={'hall-message ' + post.kind}
                data-unread={post.id === unread?.first || undefined}>
                <span className="hall-avatar" aria-hidden="true">{initials(post.author)}</span>
                <div className="hall-message-content">
                  <div className="hall-byline"><strong>{post.author}</strong>
                    <span className="hall-role">{post.role}</span>
                    <time dateTime={post.createdAt}>{clock(post.createdAt)}</time>
                  </div>
                  {replyTo && <p className="hall-quote">
                    {parent ? parent.author + ' · ' + excerpt(parent.text) : 'Reply to an earlier post'}{' '}
                    {!native && <button type="button" className="text-link" aria-haspopup="dialog"
                      onClick={() => showOriginal(replyTo)}>View original post</button>}
                  </p>}
                  <p className="hall-text">{messageText(post.text)}</p>
                  {post.meetingId ? <small>Meeting record</small> : <button type="button" className="hall-reply" onClick={() => {
                    if (reply !== post.id) edit({ reply: post.id });
                    input.current?.focus();
                  }}>Reply<span className="sr-only"> to {post.author}</span></button>}
                </div>
              </li>;
            })}
          </ol>}
      </div>
      <form className="hall-composer" onSubmit={event => void submit(event)}>
        {reply && <div className="hall-replying">
          <span>Replying to {replied?.author ?? 'an earlier post'}{replied ? ' · ' + excerpt(replied.text) : ''}</span>
          <button type="button" onClick={() => edit({ reply: null })}>Cancel reply</button>
        </div>}
        <label className="sr-only" htmlFor="town-hall-message">Message to Town Hall</label>
        <textarea id="town-hall-message" ref={input} value={text} maxLength={4_000} rows={2}
          placeholder="Message Town Hall…" disabled={sending} onChange={event => edit({ draft: event.target.value })}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}/>
        {error && <p className="hall-error" role="alert">{error}</p>}
        <div className="hall-composer-footer">
          <small>{room.receipt && !sending ? 'Send again to retry. Editing the message or reply starts a new post.'
            : isolated ? 'Comparison workers and reviewers cannot read or reply in this room.'
            : 'Connected agents can read and reply while they work.'}</small>
          <button type="submit" className="button" disabled={sending || !text.trim()}>{sending ? 'Sending…' : 'Send'}</button>
        </div>
      </form>
    </section>
    <aside aria-label="Project participants" className="hall-side">
      <section className="panel hall-panel"><h2>People &amp; agents</h2>
        <div className="hall-person"><span className="hall-avatar owner" aria-hidden="true">O</span>
          <div><strong>Owner</strong><small>Project owner</small></div></div>
        {!view.project.setup.direct && <div className="hall-person"><span className="hall-avatar" aria-hidden="true">{initials(projectLead.adapter)}</span>
          <div><strong>Project lead</strong><RunnerLabel runner={runner} adapter={projectLead.adapter}/></div></div>}
        {plan?.roles.slice(0, 4).map(role => <div className="hall-person" key={role.id}>
          <span className="hall-avatar" aria-hidden="true">{initials(role.title)}</span>
          <div><strong>{role.title}</strong><RunnerLabel runner={runners.find(item => item.id === role.agent.runnerId)} adapter={role.agent.adapter}/></div>
        </div>)}
        <button type="button" className="button secondary" onClick={onTeam}>View team</button>
      </section>
      <section className="panel hall-panel"><h2>In progress</h2>
        {active.length ? active.map(job => <div className="mini-row" key={job.id}><strong>{job.label}</strong><small>{job.adapter ?? 'Runner'}</small></div>)
          : <p className="muted">No assignments running.</p>}
      </section>
    </aside>
  </div>;
}

export function Team({ project, plan, runners }: { project: Project; plan?: Plan; runners: RunnerView[] }) {
  return <div className="stack">
    <section className="panel"><h2>Project leadership</h2>
      <div className="hall-person"><span className="hall-avatar owner" aria-hidden="true">O</span>
        <div><strong>Owner</strong><small>Sets direction and approves the plan</small></div></div>
      {!project.setup.direct && <div className="hall-person"><span className="hall-avatar" aria-hidden="true">L</span>
        <div><strong>Project lead</strong>
          <RunnerLabel runner={runners.find(runner => runner.id === project.setup.lead.runnerId)} adapter={project.setup.lead.adapter}/></div></div>}
    </section>
    {!plan && <section className="panel"><h2>Assigned roles</h2><p className="muted">Assignments appear when the plan is ready.</p></section>}
    {plan?.teams.map(team => <section className="panel" key={team.id}>
      <h2>{team.name}</h2><p>{team.mission}</p>
      {plan.roles.filter(role => role.team === team.id).map(role => <div className="hall-person" key={role.id}>
        <span className="hall-avatar" aria-hidden="true">{initials(role.title)}</span>
        <div><strong>{role.title}</strong>
          <RunnerLabel runner={runners.find(runner => runner.id === role.agent.runnerId)} adapter={role.agent.adapter}/>
          <small>{plan.tasks.filter(task => task.role === role.id).map(task => task.title).join(' · ')}</small>
        </div>
      </div>)}
    </section>)}
  </div>;
}

export function Tools({ project, runners }: { project: Project; runners: RunnerView[] }) {
  const [copied, setCopied] = useState<string>();
  const [error, setError] = useState('');
  const folder = project.packagePath;
  const separator = folder?.includes('\\') ? '\\' : '/';
  async function copy(path: string, label: string) {
    try {
      await navigator.clipboard.writeText(path);
      setCopied(label);
      setError('');
    } catch { setError('Clipboard unavailable. You can select and copy the path.'); }
  }
  return <div className="stack">
    {error && <p role="alert" className="error">{error}</p>}
    {folder && <section className="panel"><h2>Project files</h2>
      <div className="tool-row"><div><strong>Agent handoff</strong><p><code>{folder + separator + 'START_HERE.md'}</code></p></div>
        <button className="button secondary" onClick={() => void copy(folder + separator + 'START_HERE.md', 'handoff')}>
          {copied === 'handoff' ? 'Copied' : 'Copy handoff path'}
        </button></div>
      <div className="tool-row"><div><strong>Town Hall archive</strong><p><code>{folder + separator + 'town-hall.jsonl'}</code></p></div>
        <button className="button secondary" onClick={() => void copy(folder + separator + 'town-hall.jsonl', 'discussion')}>
          {copied === 'discussion' ? 'Copied' : 'Copy archive path'}
        </button></div>
      <div className="tool-row"><div><strong>Git checkout</strong><p><code>{folder + separator + 'repository'}</code></p></div>
        <button className="button secondary" onClick={() => void copy(folder + separator + 'repository', 'checkout')}>
          {copied === 'checkout' ? 'Copied' : 'Copy checkout path'}
        </button></div>
    </section>}
    {project.repository !== 'local' && <section className="panel"><h2>Source control</h2>
      <div className="tool-row"><div><strong>GitHub repository</strong><p><code>{project.repository}</code></p></div>
        <a className="button secondary" href={project.repository} target="_blank" rel="noreferrer">Open repository ↗</a>
      </div>
    </section>}
    <section className="panel"><div className="section-head"><h2>Runner tools</h2><a className="text-link" href="/runners">Manage runners</a></div>
      {runners.filter(runner => project.setup.runnerIds.includes(runner.id)).map(runner => <div className="tool-row" key={runner.id}>
        <div><strong>{runner.name}</strong><p>{runner.adapters.map(adapter => adapter.name).join(' · ')}</p></div>
        <small>{connected(runner) ? 'Online' : 'Offline'}</small>
      </div>)}
    </section>
  </div>;
}
