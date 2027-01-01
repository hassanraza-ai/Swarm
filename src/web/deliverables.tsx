import { useState } from 'react';
import { pageSize, type Deliverable, type DeliverablePage, type Format } from '../shared/deliverables.js';
import type { ProjectView } from '../shared/views.js';
import { api } from './mobile.js';
import { usePoll } from './poll.js';

function download(item: Deliverable, receipt: boolean) {
  const json = receipt || item.format === 'dataset';
  const text = receipt ? JSON.stringify({ version: 1, deliverable: item }, null, 2) : item.content;
  const url = URL.createObjectURL(new Blob([text], { type: json ? 'application/json' : 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'swarm-' + item.id + '-v' + item.revision + (receipt ? '-receipt.json' : json ? '.json' : '.txt');
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Draft = Pick<Deliverable, 'id' | 'generation' | 'title' | 'content' | 'format' | 'criteria'> &
  { previous: number | null; source?: string };

export function Deliverables({ view, offline }: { view: ProjectView; offline: boolean }) {
  const { project, discussion } = view;
  const endpoint = '/projects/' + project.id + '/deliverables';
  const [offset, page] = useState(0);
  const [result, receive] = useState<DeliverablePage>();
  const [draft, edit] = useState<Draft>();
  const [busy, wait] = useState(false);
  const [message, say] = useState('');
  const { refresh, loaded, stale } = usePoll(endpoint + '/' + project.generation + '/' + offset, 15000,
    signal => api<DeliverablePage>(endpoint + '?offset=' + offset, undefined, signal), receive);
  const locked = busy || offline || stale || !loaded || result?.generation !== project.generation;
  const posts = discussion.filter(post => post.kind === 'agent' && post.generation === project.generation);
  async function submit(input: object) {
    if (locked) return;
    wait(true);
    say('');
    try {
      await api(endpoint, input);
      edit(undefined);
      if (offset) page(0);
      else await refresh();
      say('Saved to the project.');
    } catch (error) {
      say(error instanceof Error ? error.message : 'Could not save. Check the current version.');
      await refresh();
    } finally { wait(false); }
  }
  return <section className="panel stack outputs" aria-label="Project deliverables">
    <header className="section-head wrap">
      <h2>Project deliverables</h2>
      {!draft && <button className="button secondary" disabled={locked} onClick={() => {
        say('');
        edit({ id: crypto.randomUUID(), generation: project.generation, previous: null,
          format: 'report', title: '', content: '', criteria: '' });
      }}>New deliverable</button>}
    </header>
    <p>Keep reports, designs and small datasets in this project. Accepting a version leaves code review and delivery unchanged.</p>
    {stale && <p role="alert">Could not refresh deliverables. Retrying…</p>}
    {message && <p role="status">{message}</p>}
    {draft && <form className="form" onSubmit={event => {
      event.preventDefault();
      void submit({ action: 'save', ...draft });
    }}>
      <h3>{draft.previous ? 'Revise version ' + draft.previous : 'Create a draft'}</h3>
      <small>Every saved version stays in the project. Keep credentials and private notes out.</small>
      <label>Deliverable title<input required maxLength={140} value={draft.title}
        onChange={event => edit({ ...draft, title: event.target.value })}/></label>
      <label>Format<select value={draft.format} onChange={event => edit({ ...draft, format: event.target.value as Format })}>
        <option value="report">Report · text</option><option value="design">Design · text</option>
        <option value="dataset">Dataset · JSON array of records</option>
      </select></label>
      {!!posts.length && <label>Copy an agent message<select value={draft.source ?? ''} onChange={event => {
        const post = posts.find(item => item.id === event.target.value);
        if (!post || (draft.content && !confirm('Replace this text with the selected message?'))) return;
        edit({ ...draft, source: post.id, content: post.text });
      }}>
        <option value="" disabled>Choose a recent Town Hall post</option>
        {posts.map(post => <option key={post.id} value={post.id}>{post.author} · {post.text.slice(0,70)}</option>)}
      </select></label>}
      <label>Deliverable content<textarea rows={7} maxLength={16000} required value={draft.content}
        onChange={event => edit({ ...draft, source: undefined, content: event.target.value })}/></label>
      {draft.source && <small>Editing this text removes the original message attribution.</small>}
      <label>Acceptance criteria<textarea rows={2} maxLength={2000} required value={draft.criteria}
        onChange={event => edit({ ...draft, criteria: event.target.value })}/></label>
      {draft.generation !== project.generation && <p role="alert">The run changed. Start a fresh draft.</p>}
      <div className="inline wrap">
        <button className="button" disabled={locked || draft.generation !== project.generation ||
          !draft.title.trim() || !draft.content.trim() || !draft.criteria.trim()}>Save version</button>
        <button type="button" className="text-link" disabled={busy} onClick={() => edit(undefined)}>Cancel draft</button>
      </div>
    </form>}
    {loaded && result?.items.map(item => {
      const current = item.latest === item.revision;
      const accepted = item.acceptance;
      return <details key={item.id + '/' + item.revision}>
        <summary>{item.title} · v{item.revision} · {accepted ? 'Accepted' : 'Draft'}{!current && ' · Archived'}</summary>
        <div className="stack">
          <small>{item.format} · Run {item.generation} · Saved by {item.author} · {new Date(item.createdAt).toLocaleString()}</small>
          {item.source && <small>Town Hall · {item.source.author} · {item.source.role} · {item.source.post}</small>}
          <p className="preserve">{item.content}</p>
          <small>Content SHA-256 · {item.digest}</small>
          <strong>Acceptance criteria</strong><p className="preserve">{item.criteria}</p>
          {accepted && <><strong>Accepted by {accepted.by} · {new Date(accepted.at).toLocaleString()}</strong>
            <p className="preserve">{accepted.evidence}</p></>}
          {!accepted && current && !draft && item.generation === project.generation &&
            <form className="form" onSubmit={event => {
              event.preventDefault();
              const evidence = String(new FormData(event.currentTarget).get('evidence')).trim();
              if (evidence && confirm('Accept version ' + item.revision + ' of “' + item.title + '” in this run?')) {
                void submit({ action: 'accept', generation: item.generation, id: item.id, revision: item.revision, evidence });
              }
            }}>
              <label>Acceptance evidence<textarea name="evidence" required rows={2} maxLength={4000}
                placeholder="How did you verify the criteria for this version?"/></label>
              <button className="button" disabled={locked}>Accept version</button>
            </form>}
          <div className="inline wrap">
            {current && !draft && <button className="button secondary" disabled={locked} onClick={() => {
              say('');
              edit({ id: item.id, previous: item.revision, generation: project.generation,
                title: item.title, format: item.format, criteria: item.criteria, content: item.content });
            }}>Create revision</button>}
            <button className="text-link" onClick={() => download(item, false)}>Download content</button>
            {accepted && <button className="text-link" onClick={() => download(item, true)}>Download receipt</button>}
          </div>
        </div>
      </details>;
    })}
    <div className="inline wrap">
      {offset > 0 && <button className="text-link" disabled={busy} onClick={() => page(offset - pageSize)}>Newer versions</button>}
      {loaded && result?.more && <button className="text-link" disabled={busy} onClick={() => page(offset + pageSize)}>Older versions</button>}
    </div>
  </section>;
}
