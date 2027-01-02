import { FirstRoom, PairGuide } from './onboarding.js';
import { available, managedGaps } from './readiness.js';
import { unreadPosts } from './reading.js';
import { directStaffing, comparisonAttempts } from '../shared/comparison.js';
import { CompareOptions } from './compare-options.js';
import { Routines } from './routines.js';
import { Deliverables } from './deliverables.js';
import { ComputerQueue } from './computer-queue.js';
import { PhoneReminder, usePhoneReminder } from './phone-reminder.js';
import { usePhoneTask, IncomingTask } from './phone-task.js';
import { Replay } from './replay.js';
import { Outcomes } from './outcomes.js';
import { Headquarters } from './headquarters.js';
import { SavedTeams } from './teams.js';
import { DirectFields, directInput } from './direct.js';
import { ProjectTabs, useRoomTabs } from './tabs.js';
import { Meetings } from './meetings.js';
import { Knowledge } from './knowledge.js';
import { useActivity } from './activity.js';
import { usePoll } from './poll.js';
import type { CardSummary } from '../shared/cards.js';
import { GitHubHold, type Hold } from './github-hold.js';
import { Handoffs } from './handoffs.js';
import { AdapterDetails, ProviderNotice } from './adapter-details.js';
import { DigestView } from './digest.js';
import { CompanyReport } from './finance.js';
import { DispatchControl } from './control.js';
import { BudgetFields, RunBudget } from './budget.js';
import { CompanyBoard, useCompanyCards } from './company.js';
import { TaskPanel } from './task-panel.js';
import { Review } from './review.js';
import { api, ApiError, native, forgetPhone } from './mobile.js';
import { Phones, PhoneLogin } from './phones.js';
import { DevicePairing } from './pairing.js';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { People } from './people.js';
import type { Employee, ProjectSetup } from '../shared/protocol.js';
import type { CompanyControl, JobView, Phase, ProjectSummary, ProjectView, RunnerView } from '../shared/views.js';
import { Team, Tools, TownHall } from './town-hall.js';
import { attention, Inbox, RoomPicker, sections, type RoomState } from './rooms.js';
import { Office } from './office.js';
import { TeamBoard } from './board.js';
import { desksFor } from './desks.js';
import './styles.css';

interface WorkspaceSettings {
  role?: 'report-viewer';
  activity?: string;
  control?: CompanyControl;
  local: boolean;
  signIn: boolean;
  departmentApprovals?: boolean;
  managePhones?: boolean;
  githubLogin?: string;
  githubHold?: Hold;
  mailbox?: { repository: string; repositoryId: number };
  projectsRoot?: string;
  localRunnerId?: string;
}

const labels: Record<Phase, string> = {
  planning: 'Planning', owner_input: 'Decision needed', review: 'Ready for review', executing: 'In progress',
  verifying: 'Verifying', delivered: 'Delivered', blocked: 'Blocked', cancelled: 'Cancelled',
};
const online = (runner: RunnerView) => !runner.revoked && Date.now() - Date.parse(runner.lastSeen) < 60_000;
const time = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const shortRepo = (value: string) => value === 'local' ? 'Local repository' : value.replace('https://github.com/', '').replace(/\.git$/, '');
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong';

function Mark() {
  return <span className="mark" aria-hidden="true"><i/><i/><i/><i/></span>;
}
function Status({ phase }: { phase: Phase }) {
  return <span className={'status ' + phase}><i aria-hidden="true"/>{labels[phase]}</span>;
}
function ErrorNotice({ children }: { children: ReactNode }) {
  return children ? <div role="alert" className="error">{children}</div> : null;
}
function Button({ children, onClick, secondary = false, disabled = false, submit = false }: {
  children: ReactNode; onClick?: () => void; secondary?: boolean; disabled?: boolean; submit?: boolean;
}) {
  return <button type={submit ? 'submit' : 'button'} className={secondary ? 'button secondary' : 'button'}
    onClick={onClick} disabled={disabled}>{children}</button>;
}
function Login({ onLogin }: { onLogin: () => void }) {
  const [password, setPassword] = useState('');
  const [methods, setMethods] = useState<{ github: boolean; password: boolean }>();
  useEffect(() => {
    void api<{ github: boolean; password: boolean }>('/auth/methods').then(setMethods, error => setError(errorText(error)));
  }, []);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/login', { password });
      onLogin();
    } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  return <main className="login"><section className="login-card">
    <div className="login-brand"><Mark/><strong>Swarm</strong></div>
    <h1>Sign in to Swarm</h1>
    <p>Open your private workspace for coding agents.</p>
    <ErrorNotice>{error || (new URLSearchParams(location.search).get('signin') === 'failed' &&
      'GitHub sign-in failed. Use a GitHub account authorized for this workspace.')}</ErrorNotice>
    {methods?.github && <a className="button" href="/api/v1/auth/github">Sign in with GitHub</a>}
    {methods?.password && <form className="form" onSubmit={submit}>
      <label>Owner password<input type="password" autoComplete="current-password" required value={password}
        onChange={event => setPassword(event.target.value)}/></label>
      <Button submit disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
    </form>}
  </section></main>;
}

function SetupFields({ employees, runners, workspace, setup, onSubmit, busy }: {
  employees: Employee[]; runners: RunnerView[]; workspace: WorkspaceSettings; setup?: ProjectSetup;
  onSubmit: (setup: ProjectSetup & { sourcePath?: string }, feedback?: string) => void; busy: boolean;
}) {
  const [mode, setMode] = useState(setup?.direct?.compare ? 'compare' : setup?.direct ? 'direct' : 'managed');
  const direct = mode !== 'managed', compare = mode === 'compare';
  const [source, setSource] = useState(setup ? (setup.repository === 'local' ? 'new' : 'github') : workspace.local ? 'new' : 'github');
  const local = source !== 'github';
  const active = runners.filter(runner => !runner.revoked && (!local || runner.id === workspace.localRunnerId));
  const [selected, setSelected] = useState(() => {
    if (setup) return setup.runnerIds;
    const now = Date.now();
    return runners.filter(pc => (workspace.local || native) ? !pc.revoked : available(pc, now)).map(pc => pc.id);
  });
  const [lead, setLead] = useState(setup ? setup.lead.runnerId + ':' + setup.lead.adapter : '');
  const [publisher, setPublisher] = useState(setup?.publisherId ?? '');
  const eligible = active.filter(runner => local || selected.includes(runner.id));
  const gaps = !native && !workspace.local && !direct && eligible.length ? managedGaps(eligible) : [];
  const leads = eligible.flatMap(runner => runner.adapters
    .filter(adapter => direct ? adapter.modes.includes('implement') : ['delegate', 'draft', 'revise'].every(mode => (adapter.modes as string[]).includes(mode)))
    .map(adapter => ({ key: runner.id + ':' + adapter.name, label: runner.name + ' · ' + adapter.name })));
  const publishers = eligible.filter(runner => runner.publisher);
  const leadValue = leads.find(item => item.key === lead)?.key ?? leads[0]?.key ?? '';
  const publisherValue = publishers.find(runner => runner.id === publisher)?.id ?? publishers[0]?.id ?? '';
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const [runnerId, adapter] = leadValue.split(':');
    onSubmit({
      name: String(data.get('name')), repository: local ? 'local' : String(data.get('repository')).trim(),
      sourcePath: source === 'local' ? String(data.get('sourcePath')).trim() : undefined,
      branch: String(data.get('branch')).trim(), objective: String(data.get('objective')),
      constraints: String(data.get('constraints')), runnerIds: eligible.map(runner => runner.id),
      lead: { runnerId, adapter }, publisherId: publisherValue, direct: direct ? directInput(data) : undefined,
      limits: { attempts: Number(data.get('attempts')), minutes: Number(data.get('minutes')) },
    }, setup ? direct ? 'Owner revised the direct assignment' : String(data.get('feedback')) : undefined);
  }
  if (native && setup?.direct) return <p>Open this project in your signed-in browser to revise the assignment and verification command.</p>;
  return <form className="form" onSubmit={submit}>
    {!native && <label>Workflow<select value={mode} onChange={event => setMode(event.target.value)}>
      <option value="managed">Managed project</option>
      <option value="direct">Direct assignment</option>
      <option value="compare">Compare two solutions</option>
    </select></label>}
    {setup && !direct && <label>Planning instructions<textarea name="feedback" required placeholder="What should the agents do next?" rows={3}/></label>}
    <div className="form-grid"><label>Project name<input name="name" maxLength={100} required autoComplete="off"
      defaultValue={setup?.name} placeholder="Example app"/></label>
      <label>Target branch<input name="branch" maxLength={200} required readOnly={!!setup} defaultValue={setup?.branch ?? 'main'}/></label></div>
    {workspace.local && !setup && <label>Project source<select value={source} onChange={event => setSource(event.target.value)}>
      <option value="new">New local repository</option>
      <option value="local">Import a local Git repository</option>
      <option value="github">Import a GitHub repository</option>
    </select></label>}
    {source === 'github' && <label>GitHub repository<input name="repository" type="url" readOnly={!!setup} required
      placeholder="https://github.com/owner/repository" defaultValue={setup?.repository}/></label>}
    {source === 'local' && <label>Local Git folder<input name="sourcePath" required
      placeholder="Absolute path to the source checkout"/></label>}
    <label>Objective<textarea name="objective" required rows={3} defaultValue={setup?.objective}
      placeholder="What should the agents deliver?"/></label>
    <label>Constraints<textarea name="constraints" rows={2} defaultValue={setup?.constraints}
      placeholder="Project rules, dependencies, or scope limits"/></label>
    {direct && <DirectFields compare={compare} choices={leads} employees={employees} initial={setup?.direct}/>}
    <BudgetFields key={mode} compare={compare} limits={setup?.limits ?? (direct ? { attempts: compare ? comparisonAttempts : 1, minutes: 30 } : undefined)}/>
    <fieldset><legend>Eligible runners</legend>
      {active.length ? <div className="choices">{active.map(runner => <label key={runner.id} className="choice">
        <input type="checkbox" checked={local || selected.includes(runner.id)} disabled={local}
          onChange={event => setSelected(current => event.target.checked ? [...current, runner.id] : current.filter(id => id !== runner.id))}/>
        <span>{runner.name}<small>{online(runner) ? 'Online' : 'Offline'}{runner.control?.paused && ' · Computer paused'}{!runner.timed && ' · Update and pair again for timed runs'}</small></span>
      </label>)}</div> : <p className="muted">Enroll a runner before creating a project.</p>}
    </fieldset>
    <div className="form-grid">
      <label>{compare ? 'First implementation adapter' : direct ? 'Implementation adapter' : 'Lead agent'}<select value={leadValue} onChange={event => setLead(event.target.value)} required>
        <option value="" disabled>Choose an adapter</option>
        {leads.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
      </select></label>
      <label>{local ? 'Verification runner' : 'Publishing runner'}<select value={publisherValue} onChange={event => setPublisher(event.target.value)} required>
        <option value="" disabled>Choose a publishing runner</option>
        {publishers.map(runner => <option key={runner.id} value={runner.id}>{runner.name}</option>)}
      </select></label>
    </div>
    {gaps.length > 0 && <p role="status">Managed planning still needs {gaps.join(', ')}.</p>}
    <ProviderNotice runners={eligible}/>
    <Button submit disabled={busy || !leadValue || !publisherValue || (direct && employees.filter(person => !person.paused).length < (compare ? 3 : 1))}>
      {compare ? 'Prepare comparison' : direct ? 'Prepare assignment' : setup ? 'Start revised planning' : 'Start planning'}</Button>
  </form>;
}

function RunnerPage({ runners, workspace, refresh, guide }: {
  guide: boolean;
  runners: RunnerView[]; workspace: WorkspaceSettings; refresh: () => Promise<void>;
}) {
  const [selected, select] = useState<RunnerView>();
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function enroll() {
    setError('');
    setBusy(true);
    try { setCode((await api<{ code: string }>('/enrollment-codes', {})).code); setCopied(false); }
    catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  async function revoke(runner: RunnerView) {
    if (!window.confirm('Revoke ' + runner.name + '? Its active jobs will stop.')) return;
    setError('');
    try { await api('/runners/' + runner.id + '/revoke', {}); await refresh(); }
    catch (error) { setError(errorText(error)); }
  }
  return <>
    <header className="page-title"><div><h1>Runners</h1><p>Connect the computers that will run your agents.</p></div>
      {!native && <Button onClick={() => void enroll()} disabled={busy}>Generate enrollment code</Button>}</header>
    <ErrorNotice>{error}</ErrorNotice>
    {selected && <ComputerQueue selected={selected} current={runners.find(item => item.id === selected.id)}
      refresh={refresh} close={() => select(undefined)}/>}
    {guide && <PairGuide/>}
    {workspace.managePhones && <Phones/>}
    {native ? <p>Use the signed-in browser to manage devices.</p> : <DevicePairing api={api} refresh={refresh}/>}
    {code && <section className="panel enrollment"><h2>One-time enrollment code</h2>
      <p>Use this code with the runner’s <code>enroll</code> command within 15 minutes.</p>
      <div className="inline"><code className="secret">{code}</code><Button secondary onClick={() => {
        void navigator.clipboard.writeText(code).then(() => setCopied(true), () => setCopied(false));
      }}>{copied ? 'Copied' : 'Copy'}</Button></div>
    </section>}
    <section className="panel"><div className="section-head"><h2>Connected computers</h2><span className="muted">{runners.filter(online).length} online</span></div>
      {!runners.length && <p className="muted">No runners enrolled. Generate a code in your browser to connect your first computer.</p>}
      {runners.map(runner => <div key={runner.id} className="runner-row">
        <div><strong>{runner.name}</strong> <small>· {runner.id.slice(0, 8)}</small><p>{runner.slots} {runner.slots === 1 ? 'slot' : 'slots'}{runner.publisher ? ' · Can publish' : ''}</p>
          {!runner.revoked && runner.control?.paused && <p role="status"><strong>Computer paused</strong> · Jobs will wait.
            Allow up to 70 seconds for leases to expire. Check the computer to confirm processes stopped.</p>}
          <AdapterDetails adapters={runner.adapters}/></div>
        <span className={'status ' + (online(runner) ? 'delivered' : '')}><i aria-hidden="true"/>{runner.revoked ? 'Revoked' : online(runner) ? 'Online' : 'Offline'}</span>
        {!native && !runner.revoked && <div className="runner-actions">
          {runner.control && <button type="button" className="button secondary" disabled={busy} aria-haspopup="dialog" onClick={() => { setError(''); select(runner); }}>
            {runner.control.paused ? 'Resume computer' : 'Pause computer'}
          </button>}
          {runner.id !== workspace.localRunnerId && <Button secondary disabled={busy} onClick={() => void revoke(runner)}>Revoke</Button>}
        </div>}
      </div>)}
    </section>
  </>;
}

function JobRow({ job, runner, canRetry, onRetry }: { job: JobView; runner?: RunnerView; canRetry: boolean; onRetry: () => void }) {
  const result = job.result as { summary?: string; findings?: string[] } | null;
  return <div className="job">
    <div className="job-info"><span className={'job-dot ' + job.status} aria-label={job.status}/>
      <div><strong>{job.label}</strong><p>{runner?.name ?? 'Runner'}{job.adapter ? ' · ' + job.adapter : ''}
        {runner?.control?.paused && !runner.revoked && ['queued', 'running'].includes(job.status) && ' · Computer paused'}
        {runner && !online(runner) && ['queued', 'running'].includes(job.status) ? ' · Offline' : ''}</p></div>
      <span className="job-state">{job.status === 'done' ? 'Complete' : job.status}</span></div>
    {job.error && <p className="job-error">{job.error}</p>}
    {(result?.summary && ['investigate', 'critique', 'implement'].includes(job.mode)) && <details>
      <summary>{job.mode === 'implement' ? 'Task handoff' : 'Read findings'}</summary><p>{result.summary}</p>
      {!!result.findings?.length && <ul>{result.findings.map((finding, index) => <li key={index}>{finding}</li>)}</ul>}
    </details>}
    {canRetry && <Button secondary onClick={onRetry}>Retry job</Button>}
  </div>;
}

function ProjectPage({ view, runners, workspace, refresh, room, updateRoom, employees, projects, open, stale }: {
  stale: boolean;
  projects: ProjectSummary[]; open: (card: CardSummary) => void;
  employees: Employee[];
  room: RoomState; updateRoom: (patch: Partial<RoomState>) => void;
  view: ProjectView; runners: RunnerView[]; workspace: WorkspaceSettings; refresh: () => Promise<void>;
}) {
  const { project, revisions } = view;
  const jobs = view.jobs.filter(job => job.generation === project.generation);
  const revision = revisions.find(item => item.generation === project.generation);
  const { section } = room;
  const track = section === 'Office' && projects.length > 1 && !!(view.assignments?.length || view.reviewer);
  const { cards, error: boardError, syncing } = useCompanyCards(projects, track);
  const bookings = track && !boardError ? cards : undefined;
  const [consent, setConsent] = useState<{ revision: string; repository: string; repositoryId: number }>();
  const confirmedMailbox = consent && consent.revision === revision?.id &&
    consent.repository === workspace.mailbox?.repository && consent.repositoryId === workspace.mailbox.repositoryId
    ? workspace.mailbox : undefined;
  const people = project.setup.direct ? directStaffing(project.setup.direct)
    : room.staffing?.revisionId === revision?.id ? room.staffing?.people ?? [] : [];
  const [teamVersion, setTeamVersion] = useState(0);
  const suggestedReviewer = room.staffing?.revisionId === revision?.id ? room.staffing?.reviewerId : undefined;
  const displayPlan = revision && {
    ...revision.plan, roles: revision.plan.roles.map(role => {
      const person = view.assignments?.find(item => item.roleId === role.id);
      return person ? { ...role, title: person.name + ' · ' + role.title } : role;
    }),
  };
  const setSection = (section: RoomState['section']) => updateRoom({ section });
  const [revising, setRevising] = useState(false);
  const [copiedHandoff, setCopiedHandoff] = useState(false);
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setAnswer(''), [project.questionJob]);
  async function action(method: string, body: object = {}) {
    setError('');
    setBusy(true);
    try {
      await api('/projects/' + project.id + '/' + method, body);
      await refresh();
      if (method === 'revise') setRevising(false);
    } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  const unread = section !== 'Town Hall' && unreadPosts(view.discussion ?? [], room.readThrough);
  const taskDesks = section === 'Tasks' ? desksFor(view, runners, Date.now(), employees) : [];
  const taskStates = new Map(taskDesks.flatMap(desk => desk.cards.map(card => [card.task.id, card.state] as const)));
  const jobsOf = (list: JobView[]) => list.length ? list.map(job => <JobRow key={job.id} job={job}
    runner={runners.find(runner => runner.id === job.runnerId)}
    canRetry={!busy && project.phase === 'blocked' && job.status === 'failed' && !(job.mode === 'review' && job.result) && job.generation === project.generation}
    onRetry={() => void action('retry', { jobId: job.id, attempt: job.attempt })}/>) : <p className="muted">No jobs here yet.</p>;

  return <>
    <header className="page-title"><div><div className="crumb">Projects / {shortRepo(project.setup.repository)}</div>
      <h1>{project.name}</h1><p><code>{project.setup.branch}</code>{project.base && <> · Planning revision <code>{project.base.slice(0, 8)}</code></>}</p></div>
      <Status phase={project.phase}/>
    </header>
    <TaskPanel view={view} employees={employees} runners={runners} busy={busy}
      trace={traceKey => {
        updateRoom({ section: 'Tasks', traceKey });
        requestAnimationFrame(() => document.getElementById('team-board-title')?.focus());
      }}
      retry={(jobId, attempt) => void action('retry', { jobId, attempt })}
      focus={desk => updateRoom({ section: 'Office', desk, zoomed: true })} discuss={() => setSection('Town Hall')}/>
    <nav className="section-tabs" aria-label="Project sections">{sections.filter(tab => !native || tab !== 'Wiki').map(tab =>
      <button key={tab} aria-current={tab === section ? 'page' : undefined} onClick={() => setSection(tab)}
        aria-description={tab === 'Town Hall' && unread ? (unread.gap ? 'At least ' : '') + unread.count + ' unread posts' : undefined}>
        {tab}{tab === 'Town Hall' && unread && <span className="hall-badge" aria-hidden="true">{unread.count}{unread.gap && '+'}</span>}
      </button>)}</nav>
    <ErrorNotice>{error}</ErrorNotice>
    {(project.budget?.held || section === 'Overview') ? <RunBudget project={project} runners={runners} busy={busy}
      increase={change => void action('budget', change)}/> : null}
    {project.setup.direct?.compare && project.phase === 'blocked' && section === 'Office' &&
      <section className="panel decision inline wrap"><strong>Comparison paused</strong>
        <Button secondary onClick={() => setSection('Tasks')}>View comparison</Button>
      </section>}
    {project.setup.direct?.compare && (section === 'Plan' || section === 'Overview' || section === 'Tasks') &&
      <CompareOptions view={view}/>}
    {project.question && <section className="panel decision"><h2>Decision needed</h2><p>{project.question.prompt}</p>
      <div className="inline wrap">{project.question.options.map(option => <Button key={option} secondary
        onClick={() => setAnswer(option)}>{option}</Button>)}</div>
      <form className="form" onSubmit={event => { event.preventDefault(); void action('answer', { answer, questionJob: project.questionJob }); }}>
        <label>Your answer<textarea required rows={2} value={answer} onChange={event => setAnswer(event.target.value)}/></label>
        <Button submit disabled={busy || !answer.trim()}>Send to project lead</Button>
      </form>
    </section>}
    {project.phase === 'review' && revision && <section className="panel decision">
      <div className="section-head"><h2>Revision {revision.number} is ready for review</h2>
        <Button secondary onClick={() => setSection('Plan')}>View plan</Button></div>
      <p>{revision.plan.summary}</p>
      <Button secondary onClick={() => setRevising(prev => !prev)}>Request changes</Button>
    </section>}
    {project.delivery && ['Overview', 'Tasks'].includes(section) && <section className="panel decision delivery"><h2>{project.delivery.url ? 'Verified pull request' : 'Verified local branch'}</h2>
      <p>Commit <code>{project.delivery.sha.slice(0, 8)}</code> was verified against <code>{project.delivery.base.slice(0, 8)}</code>.</p>
      <ul>{project.delivery.checks.map((check, index) => <li key={index}>{check}</li>)}</ul>
      {project.delivery.url ? <a className="button" href={project.delivery.url} target="_blank" rel="noreferrer">Review pull request ↗</a>
        : <><p><code>{project.delivery.branch}</code></p>
          {project.delivery.applied ? <p>Applied to the local target branch.</p> :
            <Button disabled={busy} onClick={() => void action('apply')}>Apply to local branch</Button>}</>}
    </section>}
    {revising && <section className="panel"><h2>Request a revision</h2>
      <SetupFields employees={employees} runners={runners} workspace={workspace} setup={project.setup} busy={busy}
        onSubmit={(setup, feedback) => void action('revise', { setup, feedback })}/></section>}
    {section === 'Town Hall' && <Meetings view={view} refresh={refresh}/>}
    {section === 'Town Hall' && <TownHall room={room} updateRoom={updateRoom} view={view} plan={displayPlan} runners={runners}
      onTeam={() => setSection('Team')} onPost={async message => {
        await api('/projects/' + project.id + '/town-hall', message);
        await refresh();
      }}/>}
    {!!view.threads?.length && <Handoffs threads={view.threads} busy={busy || !!workspace.githubHold}
      recover={(id, recoveryId, confirmedAbsent) => void action('threads/' + id + '/recover', { recoveryId, confirmedAbsent })}/>}
    {section === 'Office' && <Office desks={desksFor(view, runners, Date.now(), employees, bookings, stale, workspace.control)}
      projects={projects} open={open} notice={track && boardError ? 'Cross-room status unavailable. Retrying…'
        : syncing.size ? 'Updating bookings for changed runs…' : ''}
      selected={room.desk}
      zoomed={!!room.zoomed} angle={room.angle ?? 1} camera={updateRoom}
      select={(desk, zoomed = !!room.zoomed) => updateRoom({ desk, zoomed })} tasks={() => setSection('Tasks')} discuss={() => setSection('Town Hall')}/>}
    {section === 'Wiki' && !native && <Knowledge project={project}/>}
    {section === 'Team' && <Team project={project} plan={displayPlan} runners={runners}/>}
    {section === 'Tools' && !native && project.setup.direct && <Routines key={project.id + '/' + project.generation} project={project} offline={stale}/>}
    {section === 'Tools' && !native && <Deliverables view={view} offline={stale}/>}
    {section === 'Tools' && <Tools project={project} runners={runners}/>}
    {section === 'Overview' && <div className="columns"><div className="stack">
      <section className="panel"><h2>Project brief</h2><p className="preserve">{project.setup.objective}</p>
        {project.setup.constraints && <><h3>Constraints</h3><p className="preserve">{project.setup.constraints}</p></>}</section>
      <section className="panel"><div className="section-head"><h2>Planning work</h2><span className="muted">Run {project.generation}</span></div>
        {jobsOf(jobs.filter(job => !['implement', 'deliver', 'review'].includes(job.mode)))}</section>
    </div><div className="stack">
      {project.packagePath && <section className="panel"><h2>Agent handoff</h2>
        <p className="muted">Point an agent at START_HERE.md to give it the project history and next steps.</p>
        <p><code>{project.packagePath}</code></p>
        <Button secondary onClick={() => {
          const path = project.packagePath!;
          void navigator.clipboard.writeText(path + (path.includes('\\') ? '\\' : '/') + 'START_HERE.md')
            .then(() => setCopiedHandoff(true), () => setCopiedHandoff(false));
        }}>{copiedHandoff ? 'Copied' : 'Copy handoff path'}</Button>
      </section>}
      <section className="panel"><h2>Project runners</h2>
        {project.setup.runnerIds.map(id => {
          const runner = runners.find(runner => runner.id === id);
          return <div className="mini-row" key={id}><span>{runner?.name ?? 'Runner'}</span>
            <small>{runner && online(runner) ? 'Online' : 'Offline'}</small></div>;
        })}
      </section>
      <section className="panel"><h2>Delivery</h2>
        {jobs.some(job => job.mode === 'deliver') ? jobsOf(jobs.filter(job => job.mode === 'deliver'))
          : <p className="muted">Delivery begins after all approved tasks finish.</p>}
      </section>
    </div></div>}
    {section === 'Plan' && <div className="stack">
      {revision && !native && (revision.approved || project.phase === 'review') &&
        <SavedTeams key={revision.id + '/' + revision.approved} view={view} employees={employees} people={people}
          revision={revision} disabled={busy || stale} apply={preview => {
            setConsent(undefined);
            setTeamVersion(value => value + 1);
            updateRoom({ staffing: preview });
          }}/>}
      {!revisions.length && <section className="panel"><h2>Execution plan</h2><p className="muted">Preparing the work for your review.</p></section>}
      {revisions.map(item => <details className="panel plan" key={item.id} open={item.id === revision?.id}>
        <summary>Revision {item.number} · {item.approved ? 'Approved' : 'Proposed'}</summary>
        {item.department && <p><strong>{item.department.name}</strong> · Roster v{item.department.version} · Director review by {item.department.directorName}
          <br/>Run budget at approval · {item.department.attempts} attempts of {item.department.minutes} minutes each</p>}
        <p>{item.plan.summary}</p><h3>Teams and roles</h3>
        {item.plan.teams.map(team => <div className="team" key={team.id}><strong>{team.name}</strong><p>{team.mission}</p>
          <ul>{item.plan.roles.filter(role => role.team === team.id).map(role => <li key={role.id}>
            {role.title} · {runners.find(runner => runner.id === role.agent.runnerId)?.name ?? 'Runner'} · {role.agent.adapter}
            {view.assignments?.find(person => person.roleId === role.id && item.id === revision?.id)?.name &&
              <strong> · {view.assignments.find(person => person.roleId === role.id)?.name}</strong>}
            {project.phase === 'review' && item.id === revision?.id && <label>Employee for {role.title}
              <select disabled={busy || !!project.setup.direct} value={people.find(person => person.roleId === role.id)?.employeeId ?? ''}
                onChange={event => {
                  const employeeId = event.target.value;
                  const rest = people.filter(person => person.roleId !== role.id);
                  updateRoom({ staffing: { revisionId: item.id, reviewerId: suggestedReviewer,
                    people: employeeId ? [...rest, { roleId: role.id, employeeId }] : rest } });
                }}>
                <option value="">Use plan role only</option>
                {employees.map(person => <option key={person.id} value={person.id} disabled={person.paused}>
                  {person.name} · {person.title}{person.paused ? ' · Paused' : ''}
                </option>)}
              </select>
            </label>}
          </li>)}</ul></div>)}
        <h3>Tasks and acceptance criteria</h3>
        {item.plan.tasks.map(task => <details key={task.id}><summary>{task.title}</summary>
          <p>{task.instructions}</p><p>Role · {item.plan.roles.find(role => role.id === task.role)?.title}</p>
          {!!task.dependsOn.length && <p>After · {task.dependsOn.map(id => item.plan.tasks.find(task => task.id === id)?.title).join(', ')}</p>}
          <ul>{task.acceptance.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul></details>)}
        <h3>Verification commands</h3><ul className="checks">{item.plan.checks.map((check, index) =>
          <li key={index}><code>{check.executable} {check.args.map(arg => JSON.stringify(arg)).join(' ')}</code></li>)}</ul>
      </details>)}
    </div>}
    {section === 'Tasks' && <TeamBoard desks={taskDesks} role={room.filter}
      traceKey={room.traceKey} trace={traceKey => updateRoom({ traceKey })} stale={stale}
      filter={filter => updateRoom({ filter })} focus={desk => updateRoom({ desk, section: 'Office', zoomed: true })}/>}
    {section === 'Tasks' && <section className="panel"><h2>Execution tasks</h2>
      {revision ? revision.plan.tasks.map(task => {
        const history = jobs.filter(job => job.taskId === task.id);
        return history.length ? <div key={task.id}>{jobsOf(history)}</div> : <div key={task.id} className="job-info">
          <span className="job-dot"/><div><strong>{task.title}</strong>
          <p><span className={'card-state ' + taskStates.get(task.id)}>{taskStates.get(task.id)}</span></p></div></div>;
      }) : <p className="muted">Tasks appear when the plan is ready.</p>}
      {jobs.some(job => job.mode === 'deliver') && <><h3>Delivery</h3>{jobsOf(jobs.filter(job => job.mode === 'deliver'))}</>}
    </section>}
    {section === 'Activity' && <div className="stack">
      <Outcomes key={project.id} view={view}/>
      {!!project.decisions.length && <section className="panel"><h2>Owner decisions</h2>
        {project.decisions.map((decision, index) => <details key={index}>
          <summary>{decision.question}</summary><p className="preserve">{decision.answer}</p></details>)}
      </section>}
      <section className="panel">
        <div className="section-head wrap"><h2>Activity timeline</h2><Replay key={project.id} view={view} labels={labels} stale={stale || busy}/></div>
        {view.events.map(event => <div key={event.id} className="event"><span>{event.message}</span>
          <time dateTime={event.createdAt}>Run {event.generation} · {time(event.createdAt)}</time></div>)}
      </section>
      {view.jobs.some(job => job.generation !== project.generation) && <section className="panel"><h2>Earlier planning and execution</h2>
        {jobsOf(view.jobs.filter(job => job.generation !== project.generation))}
      </section>}
    </div>}
    {section === 'Plan' && project.phase === 'review' && revision && workspace.mailbox &&
      <section className="panel"><label className="choice">
        <input type="checkbox" checked={!!confirmedMailbox} disabled={busy || (!!workspace.githubHold && !confirmedMailbox)} onChange={event =>
          setConsent(event.target.checked ? { ...workspace.mailbox!, revision: revision.id } : undefined)}/>
        <span>Share task handoffs with everyone who can read {workspace.mailbox.repository}
          <small>Creates private issues with project and task titles, roles and dependencies. Comments include employee names, attempts and commit IDs. Dependent work waits for GitHub.</small>
        </span>
      </label></section>}
    <div className="project-actions">
      {section === 'Plan' && project.phase === 'review' && revision && <Review
        key={JSON.stringify([revision.id, people, confirmedMailbox, suggestedReviewer, teamVersion])} suggestedReviewer={suggestedReviewer} view={view} revision={revision} runners={runners}
        departmentApprovals={workspace.departmentApprovals} employees={employees} staffing={people} mailbox={confirmedMailbox?.repository} busy={busy || !!(confirmedMailbox && workspace.githubHold)}
        approve={(review, department) => void action('approve', { revisionId: revision.id, people, mailbox: confirmedMailbox, review, department })}/>}
      {project.phase === 'delivered' && <Button secondary onClick={() => setRevising(prev => !prev)}>Plan next run</Button>}
      {['blocked', 'cancelled', 'owner_input'].includes(project.phase) && <Button secondary onClick={() => setRevising(prev => !prev)}>Request revision</Button>}
      {!['cancelled', 'delivered'].includes(project.phase) && <Button secondary disabled={busy}
        onClick={() => { if (window.confirm('Cancel jobs in this run?')) void action('cancel'); }}>Cancel run</Button>}
    </div>
  </>;
}

function App() {
  const incoming = usePhoneTask();
  const [auth, setAuth] = useState<'loading' | 'in' | 'out' | 'report'>('loading');
  const [employees, setEmployees] = useState<Employee[]>([]);
  const { tabs, sync: syncTabs, clear: clearTabs, forget, pin, arrangeRoom, updateRoom } = useRoomTabs();
  const [path, setPath] = useState(location.pathname);
  const [highlight, chooseRoom] = useState('');
  const [employeeFilter, filterEmployee] = useState('');
  const [department, setDepartment] = useState('');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [runners, setRunners] = useState<RunnerView[]>([]);
  const [workspace, setWorkspace] = useState<WorkspaceSettings>({ local: false, signIn: true });
  const [view, setView] = useState<ProjectView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = /^\/projects\/([\w-]+)$/.exec(path)?.[1];
  const newProject = path === '/projects/new';
  const openProject = path === '/projects/open';
  function openCard(card: CardSummary) {
    updateRoom(card.projectId, { section: 'Tasks', filter: '', traceKey: undefined, desk: card.desk });
    // TaskPanel remains mounted in the current room. pushState alone would
    // change the URL without notifying its hashchange listener.
    if (selected === card.projectId) location.hash = 'task/' + card.key;
    else navigate('/projects/' + card.projectId + '#task/' + card.key);
  }
  function navigate(path: string) {
    if (location.pathname + location.hash !== path) history.pushState({}, '', path);
    setPath(location.pathname);
    setError('');
  }
  useEffect(() => {
    const sync = () => { setPath(location.pathname); setError(''); };
    addEventListener('popstate', sync);
    return () => removeEventListener('popstate', sync);
  }, []);
  function signOut() {
    setAuth('out');
    clearTabs(); chooseRoom(''); filterEmployee(''); setDepartment(''); setEmployees([]);
    setProjects([]); setRunners([]); setView(null);
    setWorkspace({ local: false, signIn: true });
    setError('');
  }
  function handle(error: unknown) {
    if (error instanceof ApiError && error.status === 401) signOut();
    else setError(errorText(error));
  }
  const { refresh, stale: workspaceStale } = usePoll(auth === 'out' ? undefined : 'workspace', 5000,
    async signal => {
      const workspace = await api<WorkspaceSettings>('/workspace', undefined, signal);
      if (workspace.role === 'report-viewer') return { workspace, projects: [], runners: [], employees: [] };
      const [projects, runners, employees] = await Promise.all([
        api<ProjectSummary[]>('/projects', undefined, signal), api<RunnerView[]>('/runners', undefined, signal),
        api<Employee[]>('/employees', undefined, signal),
      ]);
      return { workspace, projects, runners, employees };
    }, ({ projects, runners, workspace, employees }) => {
      if (workspace.role === 'report-viewer') {
        clearTabs(); setProjects([]); setEmployees([]); setRunners([]); setView(null);
        setWorkspace(workspace); setAuth('report');
        return;
      }
      syncTabs(workspace.githubLogin ? 'github/' + workspace.githubLogin : workspace.local ? 'local' : 'owner', projects);
      setEmployees(employees); setProjects(projects); setRunners(runners); setWorkspace(workspace); setAuth('in');
      acceptReminder();
    }, error => { if (error instanceof ApiError && error.status === 401) signOut(); }, 'activity');
  useActivity(auth === 'in' ? workspace.activity : undefined);
  const acceptReminder = usePhoneReminder(auth === 'out', refresh, () => navigate('/'));
  const activeTab = tabs.find(tab => tab.id === selected);
  const room = auth === 'in' && !newProject && !openProject ? activeTab?.id : undefined;
  const projectPoll = usePoll(room, 2500, signal => api<ProjectView>('/projects/' + room, undefined, signal),
    setView, error => {
      if (error instanceof ApiError && error.status === 401) signOut();
      if (room && error instanceof ApiError && [403, 404].includes(error.status)) {
        forget(room);
        setProjects(list => list.filter(project => project.id !== room));
        setView(null);
      }
    }, 'activity');
  async function refreshProject() {
    await Promise.all([refresh(), projectPoll.refresh()]);
  }
  const syncError = workspaceStale ? 'Workspace updates paused. Showing the last known state. Retrying…'
    : projectPoll.stale ? 'Project updates paused. Showing the last known state. Retrying…' : '';

  if (auth === 'loading') return <main className="login"><div className="login-card"><Mark/><p>Connecting to Swarm…</p>
    <ErrorNotice>{error || (workspaceStale && 'Unable to load the workspace. Retrying…')}</ErrorNotice>
    {native && (error || syncError) && <><p>Check your connection. Swarm will retry automatically.</p>
      <button className="button secondary" onClick={() => void forgetPhone().then(() => location.replace('/'), handle)}>
        Forget this phone locally</button><p>Also revoke this device in your browser.</p></>}
    </div></main>;
  if (auth === 'out' && native) return <PhoneLogin linked={!!incoming.task} connected={() => { incoming.clear(); navigate('/'); setAuth('loading'); }}/>;
  if (auth === 'out') return <Login onLogin={() => { setError(''); setAuth('loading'); }}/>;
  if (auth === 'report') return <main className="report-reader">
    <header className="section-head wrap">
      <div><div className="login-brand"><Mark/><strong>Swarm</strong></div><h1>Daily digest</h1></div>
      <Button secondary onClick={() => void api('/logout', {}).then(signOut, handle)}>Sign out</Button>
    </header>
    <p>@{workspace.githubLogin} · Report viewer · Read only</p>
    <ErrorNotice>{error}</ErrorNotice>
    {workspaceStale ? <p role="alert">Unable to confirm report access. Retrying…</p>
      : <section className="panel attempt-report finance"><DigestView/></section>}
  </main>;
  return <div className="shell">
    <aside className="sidebar"><div className="brand"><Mark/><span>Swarm<small>Agent workspace</small></span></div>
      <button className={'nav-link ' + (path === '/' ? 'current' : '')} onClick={() => navigate('/')}><span aria-hidden="true">▦</span> HQ</button>
      <button className={'nav-link ' + (path === '/board' ? 'current' : '')}
        onClick={() => { filterEmployee(''); setDepartment(''); navigate('/board'); }}><span aria-hidden="true">▥</span> Board</button>
      <button className={'nav-link ' + (path === '/runners' ? 'current' : '')} onClick={() => navigate('/runners')}><span aria-hidden="true">◉</span> Runners
        <small>{runners.filter(online).length}</small></button>
      <button className={'nav-link ' + (path === '/employees' ? 'current' : '')} onClick={() => navigate('/employees')}>
        <span aria-hidden="true">♙</span> People <small>{employees.length}</small></button>
      <div className="rail-head"><span>PROJECTS</span><button aria-label="New project" onClick={() => navigate('/projects/new')}>+</button></div>
      <nav aria-label="Projects" className="project-links">
        {projects.map(project => <button key={project.id} className={'nav-link ' + (selected === project.id ? 'current' : '')}
          onClick={() => navigate('/projects/' + project.id)}><span className="rail-dot" aria-hidden="true"/>{project.name}</button>)}
        {!projects.length && <p>No projects yet</p>}
      </nav>
      <div className="sidebar-foot"><span className="avatar">O</span><span>{workspace.githubLogin ? '@' + workspace.githubLogin : 'Owner'}<small>Private workspace</small></span>
        {workspace.signIn && <button title="Sign out" aria-label="Sign out" onClick={() => void api('/logout', {}).then(
          signOut, handle)}>
          <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none">
            <path d="M10 4H4v16h6M9 12h12m-5-5 5 5-5 5"/>
          </svg>
        </button>}</div>
    </aside>
    <div className="work-area">
      <div className="topbar"><RoomPicker control={workspace.control} refresh={refresh} projects={projects} navigate={navigate} open={openCard} stale={!!syncError}/><span className="topbar-line"/>
        <span className="topbar-title">{path === '/board' ? 'Company board' : path === '/employees' ? 'Employees' : path === '/runners' ? 'Runners' : newProject ? 'New project' : openProject ? 'Open project' : projects.find(project => project.id === selected)?.name ?? 'Headquarters'}</span>
        <button className="top-new" onClick={() => navigate('/projects/new')}>+ New project</button>
      </div>
      <ProjectTabs tabs={tabs} projects={projects} selected={selected} navigate={navigate} pin={pin}/>
      <main className="content">
        {incoming.task && <IncomingTask task={incoming.task} projects={projects} stale={!!workspaceStale}
          dismiss={incoming.clear} open={({ project, key }) => {
            incoming.clear();
            updateRoom(project, { section: 'Tasks', filter: '', traceKey: undefined });
            if (selected === project) location.hash = 'task/' + key;
            else navigate('/projects/' + project + '#task/' + key);
          }}/>}
        <ErrorNotice>{error}</ErrorNotice>
        <ErrorNotice>{syncError}</ErrorNotice>
        {workspace.githubHold && workspace.mailbox && <GitHubHold key={workspace.githubHold.version}
          hold={workspace.githubHold} destination={workspace.mailbox} refresh={refresh}/>}
        {workspace.control?.paused && <DispatchControl state={workspace.control} refresh={refresh}/>}
        {path === '/board' ? <CompanyBoard projects={projects} employees={employees} runners={runners}
          department={department} selectDepartment={setDepartment} employee={employeeFilter} select={filterEmployee} open={openCard}/> : path === '/employees' ? <People computers={runners} employees={employees} refresh={refresh}
          queue={(id, group) => { filterEmployee(id); setDepartment(group ?? ''); navigate('/board'); }} hire={async profile => {
          const employee = await api<Employee>('/employees', profile);
          setEmployees(list => [...list.filter(item => item.id !== employee.id), employee]);
        }}/> : path === '/runners' ? <RunnerPage guide={!native && !workspace.local && !projects.length} runners={runners} workspace={workspace} refresh={refresh}/> : openProject && workspace.local ? <>
          <header className="page-title"><div><h1>Open a Swarm project</h1><p>Open an existing project folder on this computer.</p></div></header>
          <section className="panel form-panel"><form className="form" onSubmit={event => {
            event.preventDefault(); setBusy(true); setError('');
            const path = String(new FormData(event.currentTarget).get('packagePath'));
            void api<{ id: string }>('/projects/open', { path }).then(async ({ id }) => {
              navigate('/projects/' + id); await refresh();
            }).catch(handle).finally(() => setBusy(false));
          }}><label>Project folder<input name="packagePath" required defaultValue={new URLSearchParams(location.search).get('path') ?? ''} placeholder="Absolute path to a .swarm folder"/></label>
            <Button submit disabled={busy}>Open project</Button></form></section>
        </> : newProject ? <>
          <header className="page-title"><div><h1>New project</h1><p>Choose the source, who will work on it and how to verify the result.</p></div></header>
          <section className="panel form-panel"><h2>Project brief and runners</h2>
            <SetupFields employees={employees} runners={runners} workspace={workspace} busy={busy} onSubmit={setup => {
              setBusy(true); setError('');
              void api<{ id: string }>('/projects', setup).then(async ({ id }) => {
                navigate('/projects/' + id); await refresh();
              }).catch(handle).finally(() => setBusy(false));
            }}/>
            {!runners.some(runner => runner.publisher && !runner.revoked) && <p>
              A publishing runner is required. <button className="text-link" onClick={() => navigate('/runners')}>Manage runners</button>
            </p>}
            {workspace.projectsRoot && <p className="muted">Projects are saved in <code>{workspace.projectsRoot}</code>.</p>}
          </section></> : selected ? activeTab && projectPoll.loaded && view?.project.id === selected ? <ProjectPage stale={!!syncError} projects={projects} open={openCard} employees={employees} room={activeTab.room} updateRoom={patch => updateRoom(selected, patch)} key={selected} view={view} runners={runners} workspace={workspace} refresh={refreshProject}/>
          : !activeTab ? <p className="panel">This project is unavailable.{' '}
            <button className="text-link" onClick={() => navigate('/')}>Return to HQ</button></p>
          : <p className="muted">Loading project…</p> : <>
            <header className="page-title"><div><h1>Headquarters</h1><p>Manage teams and decisions across project rooms.</p></div>
              <div className="inline wrap">{workspace.local && <Button secondary onClick={() => navigate('/projects/open')}>Open .swarm project</Button>}
                {!!projects.length && <CompanyReport employees={employees} open={id => {
                  updateRoom(id, { section: 'Overview' });
                  navigate('/projects/' + id);
                }}/>}
                {!!projects.length && <Button onClick={() => document.getElementById('attention')?.focus()}>
                  View decisions ({attention(projects).length})
                </Button>}</div></header>
            {projects.length ? <Headquarters projects={projects} runners={runners} layout={tabs} arrange={arrangeRoom}
              phases={labels} selected={highlight} choose={chooseRoom} paused={!!workspace.control?.paused} keep={workspace.control?.keep}
              stale={workspaceStale} open={openCard} resume={id => navigate('/projects/' + id)}
              enter={id => {
                chooseRoom(id);
                updateRoom(id, { section: 'Office', zoomed: false });
                navigate('/projects/' + id);
              }}>
              <Inbox projects={projects} employees={employees} open={(id, section, key) => {
                chooseRoom(id);
                updateRoom(id, { section, filter: '', traceKey: undefined });
                navigate('/projects/' + id + (key ? '#task/' + key : ''));
              }}/>
              {native && <PhoneReminder stale={workspaceStale}/>}
              {workspace.control && !workspace.control.paused && <DispatchControl state={workspace.control} refresh={refresh}/>}
            </Headquarters> : <>
              {native && <PhoneReminder stale={workspaceStale}/>}
              {workspace.control && !workspace.control.paused && <DispatchControl state={workspace.control} refresh={refresh}/>}
              {!workspace.local && !native ? <FirstRoom runners={runners} people={employees.filter(e => !e.paused).length}
                navigate={navigate} control={workspace.control} stale={!!workspaceStale}/> : <section className="panel empty"><div className="empty-icon"><Mark/></div><h2>Start your first project</h2>
                <p>{workspace.local ? 'Create a .swarm project to start recording its history.' : 'Connect a runner, then bring in a GitHub repository for your agents to plan and deliver.'}</p>
                <Button onClick={() => navigate(runners.length ? '/projects/new' : '/runners')}>
                  {runners.length ? 'Create a project' : 'Connect a runner'}</Button></section>}</>}
          </>}
      </main>
    </div>
  </div>;
}

createRoot(document.getElementById('root')!).render(<App/>);

if (!native && 'serviceWorker' in navigator && !navigator.userAgent.includes('Electron/')) {
  void navigator.serviceWorker.register('/sw.js').catch(() => console.warn('Swarm offline notice is unavailable'));
}
