import type { Plan, ProjectSetup, Staffing } from './protocol.js';

type Assignment = NonNullable<ProjectSetup['direct']>;
export const comparisonAttempts = 4;

export function directStaffing(direct: Assignment): Staffing {
  const people = [{ roleId: 'assignee', employeeId: direct.employeeId }];
  if (direct.compare) people.push({ roleId: 'challenger', employeeId: direct.compare.employeeId });
  return people;
}

export function comparisonPlan(setup: ProjectSetup): Plan {
  const { direct, name, objective } = setup;
  if (!direct?.compare) throw Error('Missing comparison assignment');
  const roles = [
    { id: 'assignee', title: 'Candidate A', team: 'compare', agent: setup.lead },
    { id: 'challenger', title: 'Candidate B', team: 'compare', agent: direct.compare.agent },
  ];
  return {
    summary: 'Compare two independent submissions · ' + name,
    teams: [{ id: 'compare', name: 'Comparison', mission: objective }], roles,
    tasks: roles.map((role, i) => ({
      id: i === 0 ? 'candidate-a' : 'candidate-b', role: role.id,
      title: (role.title + ' · ' + name).slice(0, 100), instructions: objective,
      dependsOn: [], acceptance: direct.acceptance,
    })),
    checks: [direct.check],
  };
}

export function candidatePlan(plan: Plan, id: string): Plan {
  const task = plan.tasks.find(item => item.id === id);
  if (!task) throw Error('Unknown comparison task');
  return { ...plan, tasks: [task], roles: plan.roles.filter(role => role.id === task.role) };
}

export const comparisonHold = 'Comparison needs a decision. Review both assessments and request a new revision.';
