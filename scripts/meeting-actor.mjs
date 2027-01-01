// Offline adapter for direct-smoke.py. Wait only for owner prompts in this test.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

let input = '';
for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
const { mode, townHall } = JSON.parse(input);
if (mode === 'implement') {
  const call = async (route, data) => {
    const response = await fetch(townHall.url + route, {
      method: 'POST', headers: { Authorization: 'Bearer ' + townHall.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data), signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw Error('Unexpected relay status ' + response.status);
    return response.json();
  };
  let after, rounds = 0, decided = false;
  const end = Date.now() + 75_000;
  while (!decided && Date.now() < end) {
    const { posts } = await call('/messages', { after, waitSeconds: 3 });
    for (const post of posts) {
      after = post.id;
      if (!post.meetingId || post.kind !== 'owner') continue;
      if (/^Meeting #1 · Decision:/.test(post.text)) {
        decided = true;
        break;
      }
      if (/^Meeting #1 · Round /.test(post.text)) {
        await call('/post', { replyTo: post.id, text: ++rounds === 1 ? 'Use a title check' : 'Compare the first line' });
      }
    }
  }
  if (!decided || rounds !== 2) throw Error('Meeting did not finish');
}
const reference = fileURLToPath(new URL('../dist/runner/reference.js', import.meta.url));
process.stdout.write(execFileSync(process.execPath, [reference], { input }));
