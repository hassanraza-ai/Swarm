import type { Agent, Plan } from './protocol.js';

// The delivery record uses the same bounded display labels as the PR body.
// The coordinator still relies on a trusted publisher to run the commands.
export function verificationLabels(plan: Plan) {
  return plan.checks.map(check => [check.executable, ...check.args].join(' ').slice(0, 100).trim());
}

// Keep the local adapter check and the coordinator's approval rules aligned.
export function taskOrder(plan: Plan): Plan['tasks'] | string {
  const completed = new Set<string>();
  const remaining = new Map(plan.tasks.map(task => [task.id, task]));
  if (remaining.size !== plan.tasks.length) return 'Task IDs must be unique';
  const sorted: Plan['tasks'] = [];
  while (remaining.size) {
    const next = [...remaining.values()].find(task => task.dependsOn.every(dep => completed.has(dep)));
    if (!next) return 'Tasks contain a cycle or an unknown dependency';
    sorted.push(next);
    completed.add(next.id);
    remaining.delete(next.id);
  }
  return sorted;
}

export function planProblem(plan: Plan, canImplement: (agent: Agent) => boolean) {
  const teams = new Set(plan.teams.map(team => team.id));
  const roles = new Set(plan.roles.map(role => role.id));
  if (teams.size !== plan.teams.length || roles.size !== plan.roles.length) return 'Team and role IDs must be unique';
  for (const role of plan.roles) {
    if (!teams.has(role.team) || !canImplement(role.agent)) {
      return 'Role ' + role.title + ' needs a team and an eligible implementation adapter';
    }
  }
  if (!plan.tasks.every(task => roles.has(task.role))) return 'Every task needs a valid role';
  const order = taskOrder(plan);
  if (typeof order === 'string') return order;
}
