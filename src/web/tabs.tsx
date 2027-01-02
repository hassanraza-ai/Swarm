import { id } from '../shared/protocol.js';
import { arrange, validFinish, type Finish, type Placement } from './layout.js';
import { useEffect, useRef, useState } from 'react';
import type { ProjectSummary } from '../shared/views.js';
import { emptyRoom, sections, type RoomState, type RoomUpdate } from './rooms.js';

const storageKey = 'swarm-rooms-v1';
type Tab = Placement & { pinned: boolean; room: RoomState };
type Session = { owner: string; tabs: Tab[] };

// Whitelist both directions. Approval choices, staffing, replies and draft
// text must stay in memory even if more fields are added to RoomState.
function preferences(room?: Partial<RoomState>) {
  const role = (value?: string) => typeof value === 'string' && /^(\$lead|\$reviewer|[a-z][a-z0-9-]{0,39})$/.test(value)
    ? value : undefined;
  return {
    section: room?.section && sections.includes(room.section) ? room.section : emptyRoom.section,
    ...(room?.readThrough === null || (typeof room?.readThrough === 'string' && id.safeParse(room.readThrough).success) ? { readThrough: room?.readThrough } : {}),
    desk: role(room?.desk), filter: role(room?.filter),
    zoomed: room?.zoomed === true, angle: room?.angle === 0 || room?.angle === 2 ? room.angle : 1,
    traceKey: typeof room?.traceKey === 'string' && /^[\w-]{1,64}\/[a-z][a-z0-9-]{0,39}$/.test(room.traceKey)
      ? room.traceKey : undefined,
  };
}

export function encodeSession(session: Session) {
  return JSON.stringify({ owner: session.owner, tabs: session.tabs.map(({ id, pinned, room, finish }) =>
    ({ id, pinned, finish: validFinish(finish), room: preferences(room) })) });
}

export function decodeSession(text: string, owner: string): Session {
  try {
    const data = JSON.parse(text);
    if (data?.owner === owner && Array.isArray(data.tabs)) {
      const tabs = data.tabs.filter((item: Tab) => typeof item?.id === 'string').map((item: Tab) => ({
        id: item.id, pinned: item.pinned === true,
        ...(validFinish(item.finish) && { finish: item.finish }), room: { ...emptyRoom, ...preferences(item.room) },
      }));
      return { owner, tabs };
    }
  } catch { /* Discard malformed or obsolete preferences. */ }
  return { owner, tabs: [] };
}

// The projects endpoint sorts by activity. Keep tab positions independent of
// that order and drop in-memory drafts when a room disappears.
export function syncTabs(previous: Tab[], projects: Pick<ProjectSummary, 'id'>[]) {
  const remaining = new Set(projects.map(item => item.id));
  const tabs = previous.filter(tab => remaining.delete(tab.id));
  if (tabs.length === previous.length && !remaining.size) return previous;
  for (const id of remaining) tabs.push({ id, pinned: false, room: emptyRoom });
  return tabs;
}

export function useRoomTabs() {
  const [session, setSession] = useState<Session>();
  const lastSaved = useRef<string>('');
  function sync(owner: string, projects: ProjectSummary[]) {
    setSession(current => {
      if (current?.owner !== owner) {
        let saved = '';
        try { saved = sessionStorage.getItem(storageKey) ?? ''; } catch { /* In-memory only. */ }
        current = decodeSession(saved, owner);
      }
      const tabs = syncTabs(current.tabs, projects);
      return tabs === current.tabs ? current : { owner, tabs };
    });
  }
  useEffect(() => {
    if (!session) return;
    const snapshot = encodeSession(session);
    if (snapshot === lastSaved.current) return;
    try {
      sessionStorage.setItem(storageKey, snapshot);
      lastSaved.current = snapshot;
    } catch { /* In-memory only. */ }
  }, [session]);
  function clear() {
    lastSaved.current = '';
    setSession(undefined);
    try { sessionStorage.removeItem(storageKey); } catch { /* Storage unavailable. */ }
  }
  function change(id: string, edit: (tab: Tab) => Tab) {
    setSession(current => current && { ...current, tabs: current.tabs.map(tab => tab.id === id ? edit(tab) : tab) });
  }
  return {
    tabs: session?.tabs ?? [], clear, sync,
    forget: (id: string) => setSession(current => current && { ...current, tabs: current.tabs.filter(tab => tab.id !== id) }),
    updateRoom: (id: string, patch: RoomUpdate) =>
      change(id, tab => ({ ...tab, room: { ...tab.room, ...(typeof patch === 'function' ? patch(tab.room) : patch) } })),
    arrangeRoom: (room: string, target: string, finish?: Finish) => setSession(current =>
      current && { ...current, tabs: arrange(current.tabs, room, target, finish) }),
    pin: (id: string) => change(id, tab => ({ ...tab, pinned: !tab.pinned })),
  };
}

export function ProjectTabs({ tabs, projects, selected, navigate, pin }: {
  tabs: Tab[]; projects: ProjectSummary[]; selected?: string;
  navigate: (path: string) => void; pin: (id: string) => void;
}) {
  const active = useRef<HTMLButtonElement>(null);
  const names = new Map(projects.map(project => [project.id, project.name]));
  const ordered = [...tabs.filter(tab => tab.pinned), ...tabs.filter(tab => !tab.pinned)];
  const position = ordered.findIndex(tab => tab.id === selected);
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected, position]);
  if (!ordered.length) return null;
  return <nav className="project-tabs" aria-label="Project tabs">
    {ordered.map(({ id, pinned }) => {
      const name = names.get(id);
      if (!name) return null;
      const label = (pinned ? 'Unpin ' : 'Pin ') + name;
      return <div className="project-tab" key={id}>
        <button ref={selected === id ? active : undefined} aria-current={selected === id ? 'page' : undefined}
          onClick={() => navigate('/projects/' + id)} title={name}>{name}</button>
        {(pinned || selected === id) && <button className="pin-tab" aria-label={label} title={label}
          onClick={() => pin(id)}>
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke="currentColor"
            strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" fill={pinned ? 'currentColor' : 'none'}>
            <path d="m14 3 7 7-2 1-4 4v4L5 9h4l4-4zM10 14l-7 7"/>
          </svg>
        </button>}
      </div>;
    })}
  </nav>;
}
