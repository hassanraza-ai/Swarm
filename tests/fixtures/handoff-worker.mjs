// Separate coordinator process using the built outbox and scheduler. Only GitHub
// is simulated. The remote journal survives an abrupt exit and allows duplicates
// so a repeated POST fails the test instead of being hidden by a unique index.
import pg from 'pg';
import { issueClient } from '../../dist/server/github-issues.js';
import { flushPublication } from '../../dist/server/mailbox.js';
import { resumeAfterPublication } from '../../dist/server/workflow.js';

const [schema, mode] = process.argv.slice(2);
if (!/^handoff_[a-f0-9]{32}$/.test(schema) || !process.env.SWARM_TEST_DATABASE_URL) throw Error('Missing fixture');
const pool = new pg.Pool({ connectionString: process.env.SWARM_TEST_DATABASE_URL, options: '-c search_path=' + schema });
const repo = { repository: 'fixture/private', repositoryId: 91, botId: 12 };
const client = issueClient(repo, async () => 'fixture', async (url, init) => {
  const path = new URL(url).pathname;
  if (path === '/repos/fixture/private')
    return Response.json({ id: 91, full_name: repo.repository, private: true, has_issues: true });
  const [, number, comments] = path.match(/^\/repos\/fixture\/private\/issues\/(\d+)(\/comments)?$/);
  const user = { id: repo.botId };
  if (!comments) {
    const { rows: [thread] } = await pool.query('SELECT id FROM github_threads WHERE issue=$1', [number]);
    return Response.json({ number: Number(number), user, state: 'open', body: '<!-- swarm-' + thread.id + ':issue -->' });
  }
  if (init.method === 'POST') {
    await pool.query('INSERT INTO simulated_comments(issue,body) VALUES($1,$2)', [number, JSON.parse(init.body).body]);
    if (mode === 'crash') process.exit(42);
    throw Error('Response lost after comment creation');
  }
  const { rows } = await pool.query('SELECT body FROM simulated_comments WHERE issue=$1', [number]);
  return Response.json(rows.map(row => ({ user, body: row.body })));
});

try {
  for (let i = 0; i < 250; i++) {
    if (!await flushPublication(pool, client, async (db, projectId, generation) => {
      await db.query('INSERT INTO releases(project_id) VALUES($1)', [projectId]);
      await resumeAfterPublication(db, projectId, generation);
    })) break;
  }
} finally { await pool.end(); }
