// A draft references positions by index. No existing employee or project IDs
// cross the creation boundary. The coordinator allocates every ID on save.
export type Position = { name: string; title: string; manager: number | null };
export type StarterTeam = { name: string; positions: Position[]; reviewer: number | null };

function position(name: string, title: string, manager: number | null = null): Position {
  return { name, title, manager };
}

export const presets: (StarterTeam & { purpose: string })[] = [
  {
    name: 'Solo assistant', purpose: 'Organize requests, research a topic and draft a response.',
    positions: [position('Avery', 'Personal assistant')], reviewer: null,
  },
  {
    name: 'Startup', purpose: 'Turn a product idea into a tested first release.',
    positions: [position('Noor', 'Product lead'), position('Rowan', 'Product engineer', 0),
      position('Tess', 'Product designer', 0), position('Iris', 'Quality reviewer')], reviewer: 3,
  },
  {
    name: 'Web agency', purpose: 'Coordinate design, content and implementation for a client site.',
    positions: [position('Aria', 'Project manager'), position('Kai', 'Web designer', 0),
      position('Remy', 'Content strategist', 0), position('Finn', 'Web developer', 0),
      position('Maya', 'Accessibility reviewer')], reviewer: 4,
  },
  {
    name: 'Software team', purpose: 'Build a feature across the application and its infrastructure.',
    positions: [position('Atlas', 'Engineering lead'), position('Sana', 'Frontend engineer', 0),
      position('Jules', 'Backend engineer', 0), position('Rory', 'Platform engineer', 0),
      position('Mira', 'Test engineer')], reviewer: 4,
  },
  {
    name: 'Research lab', purpose: 'Gather sources, analyze evidence and check conclusions.',
    positions: [position('Rhea', 'Research lead'), position('Nico', 'Research analyst', 0),
      position('Anya', 'Data scientist', 0), position('Omar', 'Methods reviewer')], reviewer: 3,
  },
];

const key = (value: string) => value.trim().normalize('NFKC').toLowerCase();

export function draftTeam(preset: StarterTeam, employees: { name: string }[]): StarterTeam {
  const taken = new Set(employees.map(person => key(person.name)));
  const positions = preset.positions.map(person => {
    let name = person.name;
    for (let i = 2; taken.has(key(name)); i++) name = person.name + ' ' + i;
    taken.add(key(name));
    return { ...person, name };
  });
  return { name: preset.name, reviewer: preset.reviewer, positions };
}

export function hiringOrder({ positions, reviewer }: StarterTeam): number[] | string {
  if (reviewer !== null && (positions.length < 2 || !positions[reviewer])) {
    return 'Choose a reviewer from this team and keep at least one other member.';
  }
  if (new Set(positions.map(person => key(person.name))).size !== positions.length) {
    return 'Give each new employee a different name.';
  }
  const pending = new Set(positions.keys());
  const order: number[] = [];
  while (pending.size) {
    const ready = [...pending].filter(i => {
      const { manager } = positions[i];
      return manager === null || order.includes(manager);
    });
    if (!ready.length) return 'Check reporting lines. Every path must lead back to the owner.';
    for (const i of ready) {
      pending.delete(i);
      order.push(i);
    }
  }
  return order;
}
