// Only the four local presets are supported. Do not persist free-form CSS,
// project names or any content from the project in layout preferences.
export const palettes = [
  { name: 'Sage', shades: ['#669b91', '#c4d8c3', '#356c66', '#d68946'] },
  { name: 'Lake', shades: ['#7293ae', '#c6d5da', '#355470', '#df8749'] },
  { name: 'Clay', shades: ['#b68161', '#e6caa7', '#984e40', '#678679'] },
  { name: 'Iris', shades: ['#9185aa', '#d2cbdc', '#664e80', '#db9f50'] },
] as const;
export type Finish = typeof palettes[number]['name'];
export type Placement = { id: string; finish?: Finish };

export function validFinish(value: unknown) {
  return palettes.find(item => item.name === value)?.name;
}

export function paletteIndex(value: Finish | undefined, position: number) {
  const index = palettes.findIndex(item => item.name === value);
  return index < 0 ? position % palettes.length : index;
}

// Swap by identity so a refresh cannot move the wrong room. Preserve the
// latest tab state (including drafts) and the other room's custom finish.
export function arrange<T extends Placement>(rows: T[], room: string, target: string, finish?: Finish): T[] {
  const from = rows.findIndex(item => item.id === room);
  const to = rows.findIndex(item => item.id === target);
  if (from < 0 || to < 0 || (from === to && finish === rows[from].finish)) return rows;
  const ordered = rows.slice();
  ordered[from] = rows[to];
  ordered[to] = { ...rows[from], finish: validFinish(finish) };
  return ordered;
}
