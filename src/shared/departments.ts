import type { Employee } from './protocol.js';
import type { CardSummary } from './cards.js';

export interface Roster {
  name: string;
  director: string;
  members: string[];
}
export interface Department extends Roster { id: string; version: number }

export function departmentWork(department: Department, employees: Employee[], cards: CardSummary[]) {
  const members = new Set(department.members);
  const own = cards.filter(card => card.employeeId && members.has(card.employeeId));
  // Count people once, even when the same specialist serves multiple rooms.
  const running = new Set(own.filter(card => card.state === 'running').map(card => card.employeeId));
  const paused = employees.filter(e => members.has(e.id) && e.paused && !running.has(e.id));
  return { cards: own, active: running.size, paused: paused.length,
    waiting: own.filter(card => card.state === 'queued' && running.has(card.employeeId)).length,
    rooms: new Set(own.map(card => card.projectId)).size };
}

export interface DepartmentApproval {
  id: string;
  version: number;
  attempts: number;
  minutes: number;
}

export interface DepartmentReceipt extends DepartmentApproval {
  name: string;
  director: string;
  directorName: string;
}
