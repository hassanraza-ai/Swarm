import type { ReportedUsage } from './views.js';

export interface Spend {
  used: number;
  repeats: number;
  metrics?: ReportedUsage;
}
export interface Allocation extends Spend {
  project: string;
  name: string;
  department: string | null;
  label: string | null;
  version: number | null;
  employee: string | null;
  person: string | null;
}
export interface Account extends Spend { id: string | null; name: string }
export interface StaffUsage extends Spend {
  projects: Account[];
  departments: Account[];
  employees: Account[];
}

function add(to: Spend, from: Spend) {
  to.used += from.used;
  to.repeats += from.repeats;
  for (const key of ['tokens', 'requests', 'estimateUsd'] as const) {
    const metric = from.metrics?.[key];
    if (!metric) continue;
    const totals = to.metrics ??= {};
    const sum = totals[key] ??= { value: 0, reports: 0 };
    sum.value += metric.value;
    sum.reports += metric.reports;
  }
}

// Count each reservation once per dimension. In particular a current roster
// must never claim earlier work or multiply a shared employee's spend.
export function staffUsage(rows: Allocation[]): StaffUsage {
  const total: Spend = { used: 0, repeats: 0 };
  for (const row of rows) add(total, row);
  const ordered = [...rows].sort((a, b) => (a.version ?? 0) - (b.version ?? 0));
  function group(id: 'project' | 'employee' | 'department', name: 'name' | 'person' | 'label', fallback: string) {
    const map = new Map<string | null, Account>();
    for (const row of ordered) {
      const key = row[id];
      const account = map.get(key) ?? { id: key, name: fallback, used: 0, repeats: 0 };
      if (key && row[name]) account.name = row[name];
      add(account, row);
      map.set(key, account);
    }
    return [...map.values()].sort((a, b) => b.used - a.used || a.name.localeCompare(b.name) ||
      (a.id ?? '').localeCompare(b.id ?? ''));
  }
  return { ...total, projects: group('project', 'name', 'Unknown project'),
    employees: group('employee', 'person', 'No named employee'),
    departments: group('department', 'label', 'No department assignment') };
}
