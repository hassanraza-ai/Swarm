function csv(rows) {
  function quote(cell) {
    const text = cell.textContent;
    const prefix = /^\s*[=+@-]/.test(text) ? "'" : '';
    return '"' + prefix + text.replaceAll('"', '""') + '"';
  }
  return Array.from(rows, row =>
    Array.from(row.cells).filter(cell => !cell.hidden).map(quote).join(',') + '\r\n'
  ).join('');
}

if (typeof module !== 'undefined') {
  module.exports = csv;
} else {
  const button = document.querySelector('button');
  button.hidden = false;
  button.addEventListener('click', () => {
    const data = csv(document.querySelector('table').rows);
    const file = new Blob([data], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.download = 'reports.csv';
    link.href = URL.createObjectURL(file);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
}
