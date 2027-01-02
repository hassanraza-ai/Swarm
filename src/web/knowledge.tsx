import { Sharing } from './wiki-sharing.js';
import { useEffect, useState } from 'react';
import type { Runbook, WikiDraft, WikiPage, WikiResults } from '../shared/knowledge.js';
import type { ProjectView } from '../shared/views.js';
import { api } from './mobile.js';
import { usePoll } from './poll.js';

const localTime = (iso: string) => new Date(iso).toLocaleString();
function download(page: WikiPage) {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, page }, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'swarm-wiki-' + page.id + '-r' + page.revision + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Editor({ page, decisions, save, cancel, busy, blocked }: {
  page?: WikiPage;
  decisions: ProjectView['project']['decisions'];
  save: (fields: WikiDraft) => void;
  cancel: () => void;
  busy: boolean;
  blocked: boolean;
}) {
  const [title, setTitle] = useState(page?.title ?? '');
  const [source, setSource] = useState(page?.source ?? '');
  const [body, setBody] = useState(page?.body ?? '');
  const [expiry, setExpiry] = useState(() => {
    const date = page ? new Date(page.expiresAt) : new Date(Date.now() + 30 * 86400000);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  return <form className="form panel" onSubmit={event => {
    event.preventDefault();
    save({ title, source, body, expiresAt: new Date(expiry).toISOString() });
  }}>
    <h3>{page ? 'Edit revision ' + page.revision : 'Propose a page'}</h3>
    <p>Every change needs review. Keep credentials and private notes out of shared pages.</p>
    {!page && decisions.length > 0 && <label>Start from an owner decision
      <select value="" onChange={event => {
        const index = Number(event.target.value);
        const item = decisions[index];
        if (!item || (title || body || source) && !confirm('Replace your draft with this decision?')) return;
        setTitle(item.question.slice(0, 140));
        setSource('Owner decisions · ' + (index + 1));
        setBody(item.question + '\n\n' + item.answer);
      }}>
        <option value="" disabled>Choose a decision</option>
        {decisions.map((item, index) => <option key={index} value={index}>{item.question}</option>)}
      </select>
    </label>}
    <label>Page title<input required maxLength={140} value={title} onChange={event => setTitle(event.target.value)}/></label>
    <label>Source<input required maxLength={500} placeholder="Decision, change or document reference"
      value={source} onChange={event => setSource(event.target.value)}/></label>
    <label>Page text<textarea required rows={7} maxLength={8000} value={body}
      onChange={event => setBody(event.target.value)}/></label>
    <label>Expires at (local time)<input required type="datetime-local" value={expiry}
      onChange={event => setExpiry(event.target.value)}/></label>
    {body.length > 8000 && <p role="alert">Shorten this text to 8,000 characters before saving.</p>}
    <div className="inline wrap">
      <button className="button" disabled={busy || blocked || !title.trim() || !source.trim() || !body.trim() || body.length > 8000}>Save proposal</button>
      <button type="button" className="button secondary" disabled={busy} onClick={cancel}>Cancel</button>
    </div>
  </form>;
}

export function Knowledge({ project }: Pick<ProjectView, 'project'>) {
  return <Library key={project.id} project={project}/>;
}

function Library({ project }: Pick<ProjectView, 'project'>) {
  const [books, setBooks] = useState<Runbook[]>([]);
  const [key, select] = useState('');
  const { stale } = usePoll('/runbooks', 15000, signal => api<Runbook[]>('/runbooks', undefined, signal), setBooks);
  const book = books.find(item => item.key === key);
  const picker = (disabled: boolean) => <div className="form">
    <label>Knowledge source
      <select value={key} disabled={disabled} onChange={e => select(e.target.value)}>
        <option value="">This project · {project.name}</option>
        {books.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
      </select>
    </label>
    {stale && <p role="status">Unable to check workspace runbooks. Retrying…</p>}
  </div>;
  if (key && !book) return <>{picker(false)}<p role="alert">This runbook is no longer available.</p></>;
  return <Pages key={key} project={project} book={book} picker={picker} offline={!!book && stale}/>;
}

function Pages({ project, book, picker, offline }: Pick<ProjectView, 'project'> & {
  book?: Runbook; picker: (disabled: boolean) => React.ReactNode; offline: boolean;
}) {
  const wiki = '/projects/' + project.id + '/wiki';
  const endpoint = book ? '/runbooks/' + book.key : wiki;
  const generation = book?.version ?? project.generation;
  const heading = book ? book.name + ' runbook' : 'Project wiki';
  const scope = book ? book.name + ' · access version ' + generation : 'run ' + generation;
  const [search, setSearch] = useState({ query: '', includeUnverified: false, offset: 0 });
  const [input, setInput] = useState('');
  const [result, setResult] = useState<WikiResults>();
  const [edit, setEdit] = useState<WikiPage | 'new'>();
  const [editingRun, setEditingRun] = useState(generation);
  const [busy, setBusy] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [message, setMessage] = useState('');
  const [now, setNow] = useState(Date.now);
  const { refresh, loaded, stale } = usePoll(JSON.stringify([endpoint, generation, search]), 15000,
    signal => api<WikiResults>(endpoint + '/search', search, signal), setResult,
    err => setSearchError(err instanceof Error ? err.message : 'Search failed'));
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  async function mutate(action: 'create' | 'edit' | 'delete' | 'verify', page?: WikiPage, draft?: WikiDraft) {
    if (busy || stale || offline || !loaded || result?.generation !== generation) return;
    if (action === 'delete' && !confirm('Delete this page and its search entries permanently?')) return;
    if (action === 'verify' && !confirm('Verify “' + page?.title + '” revision ' + page?.revision +
      ' for ' + scope + '? Confirm you have checked the source and text.')) return;
    setBusy(true);
    setMessage('');
    try {
      await api(endpoint, { action, generation: draft ? editingRun : generation, id: page?.id, revision: page?.revision, ...draft });
      setEdit(undefined);
      setMessage(draft ? 'Proposal saved. Check the source before verifying.' : action === 'verify' ? 'Page verified.' : 'Page deleted.');
      if (draft) setInput('');
      if (draft && (search.query || !search.includeUnverified || search.offset)) {
        setSearch({ query: '', includeUnverified: true, offset: 0 });
      } else if (action === 'delete' && search.offset && result.pages.length === 1) {
        setSearch({ ...search, offset: 0 });
      } else await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Change failed');
      await refresh();
    } finally { setBusy(false); }
  }
  const ready = !offline && loaded && !stale && result?.generation === generation;
  const pages = ready ? result.pages.filter(page => search.includeUnverified || Date.parse(page.expiresAt) > now) : [];
  return <section className="stack wiki" aria-label={heading}>
    <div className="panel">
      <div className="section-head"><h2>{heading}</h2>
        {!edit && !book?.archived && <button className="button" disabled={!ready || busy} onClick={() => { setMessage(''); setEditingRun(generation); setEdit('new'); }}>New page</button>}
      </div>
      {picker(!!edit || busy)}
      {book?.archived ? <p>Archived department. Include old pages to export or delete them.</p>
        : <p>{book ? 'Stored in this workspace. Changes to permissions or the roster can require a new review.'
          : 'Verified pages for run ' + generation + '.'} Agents receive a page only when you share it with an assignment.</p>}
      {!edit && <form className="form" onSubmit={event => {
        event.preventDefault();
        setMessage('');
        if (input.trim() === search.query && !search.offset) void refresh();
        else setSearch({ ...search, query: input.trim(), offset: 0 });
      }}>
        <label>{book ? 'Search this runbook' : 'Search this project'}<input type="search" value={input} maxLength={200}
          placeholder="Match all words in title, source or text" onChange={event => setInput(event.target.value)}/></label>
        <div className="inline wrap">
          <button className="button secondary" disabled={busy}>Search</button>
          <label className="choice"><input type="checkbox" checked={search.includeUnverified} disabled={busy}
            onChange={event => setSearch({ ...search, includeUnverified: event.target.checked, offset: 0 })}/>
            Include proposals and old pages</label>
        </div>
      </form>}
      {message && <p role="status">{message}</p>}
      {!ready && <p role="status">{stale ? searchError + ' · Retrying…' : 'Refreshing pages…'}</p>}
    </div>
    {edit && editingRun !== generation && <p role="alert">{book ? 'Runbook access changed.' : 'The project run changed.'} Copy your draft, cancel and check access before saving.</p>}
    {edit ? <Editor page={edit === 'new' ? undefined : edit} decisions={book ? [] : project.decisions}
      cancel={() => { setEdit(undefined); setMessage(''); }} busy={busy} blocked={!ready || editingRun !== generation}
      save={draft => void (edit === 'new' ? mutate('create', undefined, draft) : mutate('edit', edit, draft))}/>
    : ready && <>
      {!book?.archived && <Sharing key={wiki + '/' + project.generation} endpoint={wiki + '/sharing'} generation={project.generation}
        book={book} projectName={project.name}
        pages={pages.filter(p => p.status === 'verified' && Date.parse(p.expiresAt) > now)}/>}
      {!pages.length && <p className="muted">No matching pages. Include proposals and old pages to review them.</p>}
      {pages.map(page => {
        const status = Date.parse(page.expiresAt) <= now ? 'expired' : page.status;
        return <article className="panel" key={page.id}>
          <div className="crumb">{status} · {book ? 'Access version' : 'Run'} {page.generation} · Revision {page.revision}</div>
          <h3>{page.title}</h3>
          <p className="preserve">{page.body}</p>
          <p><strong>Source</strong> · {page.source}</p>
          <p className="muted">Owner · {page.owner} · Updated {localTime(page.updatedAt)}<br/>
            {page.reviewedAt && <>Reviewed by {page.reviewedBy} · {localTime(page.reviewedAt)}<br/></>}
            Expires {localTime(page.expiresAt)}</p>
          <div className="inline wrap">
            {status === 'proposal' && <button className="button" disabled={busy}
              onClick={() => void mutate('verify', page)}>Verify page</button>}
            {!book?.archived && <button className="button secondary" disabled={busy} onClick={() => { setEditingRun(generation); setEdit(page); setMessage(''); }}>Edit</button>}
            <button className="text-link" disabled={busy} onClick={() => download({ ...page, status })}>Export JSON</button>
            <button className="text-link" disabled={busy} onClick={() => void mutate('delete', page)}>Delete</button>
          </div>
        </article>;
      })}
      <div className="inline wrap">
        {search.offset > 0 && <button className="button secondary" onClick={() => setSearch({ ...search, offset: search.offset - 20 })}>Previous pages</button>}
        {result.more && <button className="button secondary" onClick={() => setSearch({ ...search, offset: search.offset + 20 })}>More pages</button>}
      </div>
    </>}
  </section>;
}
