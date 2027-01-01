import type { Employee, ProjectSetup } from '../shared/protocol.js';

type Direct = NonNullable<ProjectSetup['direct']>;

export function DirectFields({ employees, initial }: { employees: Employee[]; initial?: Direct }) {
  const available = employees.filter(employee => !employee.paused);
  return <fieldset className="form">
    <legend>Assignment details</legend>
    <p>Swarm uses the project name and objective for one task. After recording the Git revision, it waits for you to approve the employee, scope and verification command.</p>
    <label>Assigned employee<select name="assignee" required defaultValue={initial?.employeeId ?? ''}>
      <option disabled value="">Choose an active employee</option>
      {available.map(employee => <option key={employee.id} value={employee.id}>{employee.name} · {employee.title}</option>)}
    </select></label>
    {!available.length && <p>Hire or resume an employee in People first.</p>}
    <label>Acceptance criteria · one per line<textarea name="criteria" required rows={3}
      defaultValue={initial?.acceptance.join('\n')} placeholder="The CSV includes every visible column"/></label>
    <label>Verification executable<input name="executable" required maxLength={200} placeholder="npm"
      defaultValue={initial?.check.executable}/></label>
    <label>Arguments · one per line<textarea name="args" rows={3} defaultValue={initial?.check.args.join('\n')}
      placeholder={'run\ntest'}/></label>
    <p>Enter each argument without shell quoting. Verification runs on the publishing computer after implementation. Use a trusted checkout and command.</p>
  </fieldset>;
}

export function directInput(data: FormData): Direct {
  const lines = (name: string) => String(data.get(name) ?? '').split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  return { employeeId: String(data.get('assignee')), acceptance: lines('criteria'),
    check: { executable: String(data.get('executable')).trim(), args: lines('args') } };
}
