"""Exercise first-run shared HQ against a disposable schema and real loopback runner.
Requires a built checkout, SWARM_TEST_DATABASE_URL and Python Playwright with Chromium.
"""
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SERVER = r"""
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import pg from 'pg';
import { migrate } from './dist/server/db.js';
import { createApp } from './dist/server/app.js';
const connectionString = process.env.SWARM_TEST_DATABASE_URL;
if (!connectionString) throw Error('Set SWARM_TEST_DATABASE_URL to a disposable PostgreSQL service');
const schema = 'setup_' + randomUUID().replaceAll('-', '');
const admin = new pg.Pool({connectionString});
const db = new pg.Pool({connectionString, options:'-c search_path=' + schema});
await admin.query('CREATE SCHEMA ' + schema);
try {
  await migrate(db);
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const app = createApp(db, {origin, ownerPassword:process.env.TEST_OWNER});
  app.use(express.static('dist/web'));
  server.on('request', app);
  console.log(origin);
  await once(process, 'SIGTERM');
  server.closeAllConnections();
  server.close();
} finally {
  await db.end();
  await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
  await admin.end();
}
"""


def compare_snapshot(page, origin, width):
    """Add two linked issues to the browser response only. No GitHub requests."""
    writes = []
    path = "/api/v1" + page.url[len(origin):]

    def linked(route):
        response = route.fetch()
        data = response.json()
        data["threads"] = [
            dict(id=str(i), issue=i, repository="fixture/private", state="confirmed", taskId="task-" + str(i))
            for i in (9, 10)
        ]
        route.fulfill(response=response, json=data)

    page.route(origin + path, linked)
    page.on("request", lambda request: writes.append(request.method) if request.method != "GET"
            or not request.url.startswith(origin + "/") else None)
    guide = page.locator(".project-snapshot")
    toggle = guide.locator("summary")
    toggle.click(timeout=20000)
    export = guide.get_by_label("View export")
    source = "URL\tSquad\tStatus\nhttps://github.com/fixture/private/issues/9\tExport-only\t<em>Review</em>\n"
    source += "https://github.com/other/private/issues/9\tSecret team\tSecret status\n"

    def choose(data):
        export.set_input_files({"name": "projects.tsv", "mimeType": "text/tab-separated-values", "buffer": data.encode()})

    choose(source)
    expect(guide).to_contain_text("Matched 1 of 2")
    guide.get_by_label("Team column").select_option(label="Squad")
    expect(guide).to_contain_text("Export-only")
    expect(guide).to_contain_text("<em>Review</em>")
    expect(guide.locator("em")).to_have_count(0)
    assert "Secret" not in guide.inner_text()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    choose("invalid")
    expect(guide).to_contain_text("not a consistent")
    expect(guide).not_to_contain_text("Export-only")
    choose(source)
    expect(guide).to_contain_text("Matched 1 of 2")
    toggle.click()
    toggle.click()
    expect(guide).not_to_contain_text("Matched 1 of 2")
    assert not export.input_value()
    assert not writes, writes
    assert page.evaluate("![localStorage, sessionStorage].some(s => JSON.stringify(s).includes('Export-only'))")
    print(width, "static view mapping, issue isolation, inert text, invalid replacement and clearing passed")


def revoke_computer(page, origin, cfg, width):
    auth = json.loads(Path(str(cfg) + ".credentials.json").read_text())
    page.get_by_role("button", name=re.compile("^Runners")).first.click()
    page.get_by_role("button", name="Revoke", exact=True).click()
    preview = page.get_by_role("dialog", name="Revoke computer?")
    expect(preview).to_contain_text("1 queued")
    expect(preview).to_contain_text("Test launch")
    expect(preview).to_contain_text("GitHub")
    expect(preview).to_contain_text(auth["id"][:8])
    assert auth["token"] not in preview.inner_text()
    assert preview.evaluate("d => d.scrollWidth <= d.clientWidth + 1")
    # Dismissing the review must leave the credential and queued job intact.
    preview.get_by_role("button", name="Cancel", exact=True).click()
    api = page.context.request
    assert not api.get(origin + "/api/v1/runners").json()[0]["revoked"]
    if width == 375:
        page.route("**/api/v1/runners/*/control", lambda route: route.abort())
    page.get_by_role("button", name="Revoke", exact=True).click()
    if width == 375:
        expect(preview).to_contain_text("Could not load")
        preview.get_by_text("Lost computer", exact=False).click()
        urgent = preview.get_by_role("button", name="Revoke without queue check")
        page.once("dialog", lambda dialog: dialog.dismiss())
        urgent.click()
        assert not api.get(origin + "/api/v1/runners").json()[0]["revoked"]
        page.once("dialog", lambda dialog: dialog.accept())
        urgent.click()
    else:
        preview.get_by_role("button", name="Revoke computer", exact=True).click()
    expect(page.get_by_text("Revoked", exact=True)).to_be_visible()
    assert api.post(origin + "/api/v1/runner/claim", data={},
                    headers={"Authorization": "Bearer " + auth["token"]}).status == 401
    print(width, "queue preview, cancel, revoke and rejection of old runner passed")


def run(browser, folder, width):
    password = secrets.token_urlsafe(30)
    server = subprocess.Popen(["node", "--input-type=module", "-e", SERVER], cwd=ROOT, text=True,
                              env={**os.environ, "TEST_OWNER": password}, stdout=subprocess.PIPE)
    context = browser.new_context(viewport={"width": width, "height": 812}, service_workers="block")
    page = context.new_page()
    page.set_default_timeout(15000)
    runner = None
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def click(name):
        page.get_by_role("button", name=name, exact=True).click()

    def fits():
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")

    try:
        origin = server.stdout.readline().strip()
        assert origin.startswith("http://127.0.0.1:")
        page.goto(origin)
        page.get_by_label("Owner password").fill(password)
        click("Sign in")
        expect(page.get_by_text("Pair a trusted computer", exact=False)).to_be_visible()
        fits()
        click("Pause company")
        click("Pause all rooms")
        expect(page.get_by_text("New rooms will wait", exact=False)).to_be_visible()
        click("Set up a computer")
        expect(page.locator(".pair-guide")).to_contain_text("init .runner/config.json " + origin)
        fits()
        cfg = Path(folder) / "pc.json"
        cli = ["node", "dist/runner/index.js"]
        subprocess.run([*cli, "init", cfg, origin, "--reference"], cwd=ROOT, check=True)
        cfg.write_text(json.dumps({**json.loads(cfg.read_text()), "publisher": True, "name": "Studio"}))
        runner = subprocess.Popen([*cli, "pair", cfg], cwd=ROOT, text=True, stdout=subprocess.PIPE)
        assert origin in runner.stdout.readline()
        code = re.search(r"[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}", runner.stdout.readline()).group()
        page.get_by_label("Pairing code").fill(code)
        click("Review computer")
        expect(page.get_by_role("heading", name="Studio")).to_be_visible()
        click("Approve computer")
        assert runner.wait(timeout=15) == 0
        page.goto(origin)
        expect(page.get_by_text("Start the runner on", exact=False)).to_be_visible()
        runner = subprocess.Popen([*cli, "start", cfg], cwd=ROOT)
        expect(page.get_by_text("Available computers cover", exact=False)).to_be_visible(timeout=20000)
        click("Open People")
        click("Build a team")
        page.get_by_role("button", name=re.compile("Solo assistant")).click()
        click("Review team")
        click("Hire 1 employee and save team")
        expect(page.get_by_role("dialog")).to_have_count(0)
        page.goto(origin)
        expect(page.locator(".first-room")).to_contain_text("1 active")
        fits()
        click("Create a project")
        expect(page.get_by_role("checkbox", name="Studio Online")).to_be_checked()
        page.get_by_label("Project name").fill("Test launch")
        page.get_by_label("GitHub repository").fill("https://github.com/fixture/swarm")
        page.get_by_label("Objective").fill("Verify a private company setup")
        assert context.request.get(origin + "/api/v1/company/control").json()["paused"]
        click("Start planning")
        page.wait_for_url(re.compile(r"/projects/[0-9a-f-]{36}$"))
        if "--projects" in sys.argv:
            compare_snapshot(page, origin, width)
        page.goto(origin)
        expect(page.get_by_role("heading", name="Headquarters")).to_be_visible()
        expect(page.locator(".first-room")).to_have_count(0)
        state = context.request.get(origin + "/api/v1/company/control").json()
        assert state["paused"] and state["queued"] == 1 and state["active"] == 0
        if "--revocation" in sys.argv:
            runner.terminate()
            runner.wait(timeout=12)
            revoke_computer(page, origin, cfg, width)
        assert not errors, errors
        print(width, "shared owner sign-in, pause, pair, start, first hire and held project passed")
    finally:
        if runner and runner.poll() is None:
            runner.terminate()
            runner.wait(timeout=12)
        context.close()
        server.terminate()
        server.wait(timeout=12)


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM"))
        try:
            for width in (375, 1360):
                with tempfile.TemporaryDirectory() as folder:
                    run(browser, folder, width)
        finally:
            browser.close()
