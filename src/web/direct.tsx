import { useState } from 'react';
import type { Employee, ProjectSetup } from '../shared/protocol.js';

type Direct = NonNullable<ProjectSetup['direct']>;

export function DirectFields({ employees, initial, compare, choices }: {
  employees: Employee[]; initial?: Direct; compare: boolean; choices: { key: string; label: string }[];
}) {
  const [first, setFirst] = useState(initial?.employeeId ?? '');
  const [second, setSecond] = useState(initial?.compare?.employeeId ?? '');
  const available = employees.filter(employee => !employee.paused);
  return <fieldset className="form">
    <legend>{compare ? 'Compare two solutions' : 'Assignment details'}</legend>
    {compare ? <p>Two employees start from the same revision in separate worktrees. A third employee checks both
      solutions against the same acceptance criteria. Choose the reviewer before approval.</p> : <p>Swarm uses the project name and objective for one task. After recording the Git revision, it waits for you to approve the employee, scope and verification command.</p>}
    <label>{compare ? 'First employee' : 'Assigned employee'}<select name="assignee" required
      value={available.some(e => e.id === first) ? first : ''} onChange={e => setFirst(e.target.value)}>
      <option disabled value="">Choose an active employee</option>
      {available.map(employee => <option key={employee.id} value={employee.id}>{employee.name} · {employee.title}</option>)}
    </select></label>
    {compare && <>
      <label>Second employee<select name="second" required
        value={available.some(e => e.id === second && e.id !== first) ? second : ''} onChange={e => setSecond(e.target.value)}>
        <option disabled value="">Choose another employee</option>
        {available.filter(e => e.id !== first).map(e => <option key={e.id} value={e.id}>{e.name} · {e.title}</option>)}
      </select></label>
      <label>Second implementation adapter<select name="secondAdapter" required
        defaultValue={initial?.compare ? initial.compare.agent.runnerId + ':' + initial.compare.agent.adapter : choices[0]?.key}>
        {choices.map(choice => <option key={choice.key} value={choice.key}>{choice.label}</option>)}
      </select></label>
      {available.length < 3 && <p>Hire or resume at least three employees for two submissions and an independent review.</p>}
    </>}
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
  const [runnerId, adapter] = String(data.get('secondAdapter') ?? '').split(':');
  return { employeeId: String(data.get('assignee')), acceptance: lines('criteria'),
    ...(data.has('second') ? { compare: { employeeId: String(data.get('second')), agent: { runnerId, adapter } } } : {}),
    check: { executable: String(data.get('executable')).trim(), args: lines('args') } };
}
