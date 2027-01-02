"""Exercise read-only report sessions on loopback with a simulated GitHub identity."""
import os
from pathlib import Path
import subprocess
import tempfile
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SERVER = r"""
import { createServer } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import { createApp } from './dist/server/app.js';
import { LocalStore, localRunnerId } from './dist/server/local-store.js';
import { agentModes } from './dist/shared/protocol.js';
const store = await LocalStore.open(process.env.TEST_DIR);
await store.setLocalRunner({ name: 'Private PC', slots: 1, publisher: true,
  adapters: [{ name: 'demo', modes: agentModes }] });
const project = await store.createProject({ name: 'Export quality', repository: 'local', branch: 'main',
  objective: 'Private objective', constraints: '', runnerIds: [localRunnerId],
  lead: {runnerId:localRunnerId,adapter:'demo'}, publisherId:localRunnerId });
const server = createServer().listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const github = { ownerId:'42', reportViewerIds:['7'], clientId:'test', clientSecret:'offline',
  request: async url => Response.json(url === 'https://api.github.com/user'
    ? { id:7,login:'viewer-demo' } : { access_token:'simulation' }) };
const app = createApp(store, { origin, github });
app.use(express.static('dist/web'));
app.get('/projects/:id', (req,res)=>res.sendFile('dist/web/index.html',{root:process.cwd()}));
server.on('request',app);
console.log(origin,project);
"""


def run(browser, origin, project, width):
    context = browser.new_context(viewport={"width": width, "height": 812}, service_workers="block")
    page = context.new_page()
    page.set_default_timeout(9000)
    requested = []
    page.on("request", lambda req: requested.append(urlsplit(req.url).path))
    start = context.request.get(origin + "/api/v1/auth/github", max_redirects=0)
    assert start.status == 303
    params = parse_qs(urlsplit(start.headers["location"]).query)
    page.goto(origin + "/api/v1/auth/github/callback?code=offline&state=" + params["state"][0])
    for path in ["/", "/projects/" + project]:
        if path != "/":
            page.goto(origin + path)
        expect(page.get_by_role("heading", name="Daily digest")).to_be_visible()
        expect(page.get_by_text("Export quality", exact=True)).to_be_visible()
        expect(page.get_by_text("@viewer-demo", exact=False)).to_be_visible()
        expect(page.get_by_role("button")).to_have_count(1)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        assert "Private objective" not in page.locator("body").inner_text()
    assert not any(path.startswith("/api/v1/") and path not in (
        "/api/v1/auth/github/callback", "/api/v1/workspace", "/api/v1/company/digest") for path in requested), requested
    assert context.request.get(origin + "/api/v1/projects/" + project).status == 403
    page.get_by_role("button", name="Sign out").press("Enter")
    expect(page.get_by_role("heading", name="Sign in to Swarm")).to_be_visible()
    assert context.request.get(origin + "/api/v1/company/digest").status == 401
    context.close()
    print(width, "read digest, denied project, checked requests and ended viewer session")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder, sync_playwright() as playwright:
        server = subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, text=True,
                                  env={**os.environ, "TEST_DIR": folder}, stdout=subprocess.PIPE)
        try:
            origin, project = server.stdout.readline().split()
            browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM"))
            try:
                for width in (375, 1360):
                    run(browser, origin, project, width)
            finally:
                browser.close()
        finally:
            server.terminate()
            server.wait(timeout=10)
