// A company address is an origin only. Do not interpret pasted sign-in
// callbacks, deep links, credentials or browser-specific host shortcuts.
function companyOrigin(value) {
  if (typeof value !== 'string' || value.length > 320) return null;
  const match = /^https:\/\/([a-z0-9.-]+|\[[0-9a-f:]+\])(?::([1-9][0-9]{0,4}))?\/?$/i.exec(value.trim());
  if (!match) return null;
  const host = match[1].toLowerCase();
  if (!host.startsWith('[') && (host.length > 253 || !host.split('.').every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))) return null;
  try {
    const url = new URL(value.trim());
    return url.hostname === host ? url.origin : null;
  } catch { return null; }
}

module.exports = { companyOrigin };
