import { useEffect, useState } from 'react';
import type { ProjectSummary } from '../shared/views.js';
import { native } from './mobile.js';
import { listenForTasks, type TaskLink } from './task-links.js';

export function usePhoneTask() {
  const [task, setTask] = useState<TaskLink>();
  useEffect(() => {
    if (!native) return;
    let current = true;
    let stop: (() => void) | undefined;
    void import('@capacitor/app').then(({ App }) => {
      if (current) stop = listenForTasks(App, setTask);
    }).catch(() => {});
    return () => { current = false; stop?.(); };
  }, []);
  return { task, clear: () => setTask(undefined) };
}

export function IncomingTask({ task, projects, stale, dismiss, open }: {
  task: TaskLink; projects: ProjectSummary[]; stale: boolean;
  dismiss: () => void; open: (task: TaskLink) => void;
}) {
  const room = projects.find(p => p.id === task.project);
  return <section className="panel decision" aria-label="Incoming task">
    <h2>Task link received</h2>
    <p>{stale ? 'Waiting for a workspace update.' : !room ? 'This project is unavailable in this workspace.'
      : room.name + ' · ' + task.key.split('/')[1]}</p>
    <div className="inline wrap">
      {room && !stale && <button className="button" onClick={() => open(task)}>View linked task</button>}
      <button className="button secondary" onClick={dismiss}>Dismiss</button>
    </div>
  </section>;
}
