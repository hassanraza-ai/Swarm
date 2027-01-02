const assert = require('node:assert/strict');
const csv = require('./export.js');
assert.equal(typeof csv, 'function', 'Export a function from export.js when running in Node');

// The same function accepts the table rows in the browser and in this check.
function rows(...values) {
  return values.map(row => ({ cells: row.map((textContent, i) => ({ textContent, hidden: i === 1 })) }));
}
assert.equal(csv(rows(['Project', 'ID', 'Lead'], ['UI, v2', 'private', 'Ana "AJ"'],
  ['Next\nstep', 'private', 'Chloé'], ['', 'private', '0'])),
  '"Project","Lead"\r\n"UI, v2","Ana ""AJ"""\r\n"Next\nstep","Chloé"\r\n"","0"\r\n');
for (const value of ['=1+2', ' +4', '-1', '@A', '\t=5']) {
  assert.equal(csv(rows([value, 'private'])), '"' + "'" + value + '"\r\n');
}
assert.equal(csv(rows()), '');
console.log('CSV contract passed');
