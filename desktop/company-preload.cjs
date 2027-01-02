// Only the bundled dialog uses this preload. No IPC bridge is exposed to pages.
const { ipcRenderer } = require('electron');
window.addEventListener('DOMContentLoaded', () => {
  const input = document.getElementById('address');
  const output = document.getElementById('error');
  const submit = document.querySelector('button[type=submit]');
  document.querySelector('button[type=button]').onclick = () => window.close();
  document.addEventListener('keydown', event => { if (event.key === 'Escape') window.close(); });
  document.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    input.readOnly = true;
    output.textContent = '';
    try {
      const result = await ipcRenderer.invoke('swarm:join', input.value);
      if (result === 'opened') return window.close();
      if (result === 'invalid') output.textContent = 'Use an HTTPS address without a path, sign-in code or password.';
      if (result === 'failed') output.textContent = 'Could not open your browser. Check your default browser and try again.';
    } finally {
      submit.disabled = false;
      input.readOnly = false;
      input.focus();
    }
  };
});
