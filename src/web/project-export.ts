import type { ThreadView } from '../shared/views.js';

export const maxExportBytes = 2 * 1024 * 1024;
export const tooLarge = 'Choose a smaller view with at most 2 MiB, 10,000 items and 100 columns.';
const malformed = 'The file is not a consistent tab-separated table. Export the view again.';

// A spreadsheet cell can contain quoted tabs, newlines and doubled quotes.
// Reject stray quotes and misaligned rows instead of shifting a field to another issue.
function* rows(text: string) {
  let row: string[] = [], cell = '', quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === undefined) throw Error(malformed);
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === undefined || c === '\t' || c === '\n' || c === '\r') {
      row.push(cell.trim());
      if (row.length > 100) throw Error(tooLarge);
      cell = '';
      closed = false;
      if (c !== '\t') {
        if (row.length > 1 || row[0]) yield row;
        row = [];
        if (c === '\r' && text[i + 1] === '\n') i++;
      }
    } else if (closed || (c === '"' && cell)) throw Error(malformed);
    else if (c === '"') quoted = true;
    else cell += c;
  }
}

export function readProjectExport(text: string, threads: ThreadView[]) {
  if (text.length > maxExportBytes) throw Error(tooLarge);
  if (text.includes('\0')) throw Error(malformed);
  const issues = new Map(threads.filter(t => t.issue).map(t =>
    ['https://github.com/' + t.repository.toLowerCase() + '/issues/' + t.issue, t.id]));
  const table = rows(text.replace(/^\uFEFF/, ''));
  const headers = table.next().value;
  if (!headers || headers.length < 2 || headers.some(h => !h || h.length > 120)) throw Error(malformed);
  const keys = headers.map(h => h.toLowerCase());
  if (new Set(keys).size !== keys.length) throw Error('Choose a view with distinct column names.');
  const link = ['url', 'issue url', 'item url', 'title url'].map(k => keys.indexOf(k)).find(i => i >= 0);
  if (link === undefined) throw Error('Include an issue URL column named URL, Issue URL, Item URL or Title URL.');
  const matches = new Map<string, string[]>();
  let total = 0;
  for (const values of table) {
    if (++total > 10000) throw Error(tooLarge);
    if (values.length !== headers.length) throw Error(malformed);
    const url = values[link];
    if (!/^[\x21-\x7e]+$/.test(url)) continue;
    const id = issues.get(url.toLowerCase());
    if (!id) continue;
    if (matches.has(id)) throw Error('The view lists the same room issue twice. Choose a view with one row per issue.');
    matches.set(id, values.map(v => v.length > 500 ? v.slice(0, 499) + '…' : v));
  }
  if (!matches.size) throw Error('No issue URLs match this room. Check the repository and export the current view.');
  const options = headers.map((name, index) => ({ name, index })).filter(o => o.index !== link);
  return { options, matches, status: keys.indexOf('status'), team: keys.indexOf('team') };
}
