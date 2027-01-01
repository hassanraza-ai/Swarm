"""Run after npm run build, with Python Playwright and Chromium installed.

Starts a disposable loopback server and local reference runner. All projects,
employee permissions and Git commits stay under a temporary SWARM_HOME.
Set CHROMIUM to use an existing Chromium executable.
"""

import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import urllib.request

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def exercise(page, url, api, width, paths, runner, worker, reviewer):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(15_000)
    page.goto(url + "/employees")
    page.get_by_role("button", name="Sam Developer").click()
    page.get_by_text("Assignment permissions", exact=True).click()
    page.get_by_label("Any eligible project computer").uncheck()
    page.locator("input[name=computer]").check()
    page.get_by_label("Review submissions").uncheck()
    page.get_by_label("Any GitHub repository").uncheck()
    page.locator("textarea[name=repos]").fill("https://github.com/fixture/test")
    page.get_by_label("Maximum minutes").fill("5")
    page.get_by_role("button", name="Save permissions").click()
    expect(page.get_by_text("Saved permissions")).to_be_visible()
    rules = api("employees/" + worker + "/permissions")["rules"]
    assert rules["computers"] == [runner] and not rules["review"] and rules["minutes"] == 5
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")

    title = f"Direct demo {width}"
    independent = width == 1360
    page.goto(url + "/projects/new")
    page.get_by_label("Workflow").select_option("direct")
    page.get_by_label("Project name").fill(title)
    page.get_by_label("Objective").fill("Write the title to swarm-demo/direct.txt")
    page.get_by_label("Assigned employee").select_option(worker)
    page.get_by_label("Acceptance criteria").fill("Title is present\nThe title is the first line")
    page.get_by_label("Verification executable").fill("node")
    page.get_by_label("Arguments").fill(
        "-e\nrequire('node:assert').equal(require('node:fs').readFileSync('swarm-demo/direct.txt','utf8')"
        f".trim(), 'Swarm demonstration · {title}')")
    assert page.get_by_label("Attempt limit").input_value() == "1"
    if independent:
        page.get_by_label("Attempt limit").fill("2")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")

    def create():
        with page.expect_response(lambda r: r.url.endswith("/projects") and r.request.method == "POST") as response:
            page.get_by_role("button", name="Prepare assignment").click()
        return response.value

    denied = create()
    assert denied.status == 422 and "time limit" in denied.text()
    page.get_by_label("Minutes per attempt").fill("5")
    created = create()
    assert created.ok, created.text()
    path = "projects/" + created.json()["id"]
    page.get_by_role("button", name="View plan").click()
    assignee = page.get_by_label("Employee for Assignee")
    assert assignee.is_disabled() and assignee.input_value() == worker
    view = api(path)
    assert view["project"]["phase"] == "review" and view["project"]["budget"]["used"] == 0
    page.get_by_role("button", name="Review and start").click()
    dialog = page.locator("dialog[open]")
    expect(dialog).to_contain_text("Sam ·")
    expect(dialog).to_contain_text("The title is the first line")
    assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    if independent:
        dialog.get_by_label("Reviewer").select_option(reviewer)
        dialog.get_by_label("Review computer").select_option(index=1)
    with page.expect_response(lambda r: r.url.endswith("/approve")) as approved:
        dialog.get_by_role("button", name="Approve revision 1 and start").click()
    assert approved.value.ok, approved.value.text()
    for _ in range(180):
        view = api(path)
        if view["project"]["phase"] in ("delivered", "blocked"):
            break
        time.sleep(.25)
    project = view["project"]
    assert project["phase"] == "delivered", view["jobs"]
    assert project["budget"]["used"] == (2 if independent else 1)
    modes = ["inspect", "implement"] + (["review"] if independent else []) + ["deliver"]
    assert [job["mode"] for job in view["jobs"]] == modes
    assert view["assignments"][0]["id"] == worker
    page.get_by_role("button", name="Office", exact=True).click()
    page.get_by_role("button", name="Team wall").first.click()
    dialog.get_by_role("button", name="Done 1").click()
    expect(dialog).to_contain_text("Sam · Assignee")
    paths[width] = url + "/" + path + "#task/" + view["revisions"][0]["id"] + "/direct"
    dialog.get_by_role("button", name="Close", exact=True).click()
    for size in reversed(paths):
        page.keyboard.press("Control+k")
        box = page.get_by_label("Find a project or task")
        box.fill(f"Sam done {size}")
        dialog.get_by_role("button", name=f"Direct demo {size}").wait_for()
        assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        box.press("ArrowDown")
        page.keyboard.press("Enter")
        page.wait_for_url(paths[size])
        page.get_by_role("dialog", name=f"Direct demo {size}").wait_for()
        dialog.get_by_role("button", name="Close", exact=True).click()
    assert not errors, errors
    print(width, modes, project["delivery"]["sha"])


def run(home):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    url = f"http://127.0.0.1:{port}"

    def api(path, data=None):
        request = urllib.request.Request(url + "/api/v1/" + path,
            data=json.dumps(data).encode() if data else None,
            headers={"Content-Type": "application/json", "Origin": url})
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.load(response)

    env = {k: v for k, v in os.environ.items() if not k.startswith("SWARM_")}
    env.update(SWARM_STORAGE="local", SWARM_LOCAL_ADAPTER="reference", SWARM_HOME=home,
               PORT=str(port), HOST="127.0.0.1")
    server = subprocess.Popen(["node", "dist/server/index.js"], env=env, cwd=ROOT)
    try:
        for _ in range(150):
            if server.poll() is not None:
                raise RuntimeError("Local server stopped")
            try:
                if Path(api("workspace")["projectsRoot"]).resolve() != Path(home, "projects").resolve():
                    raise RuntimeError("Unexpected workspace")
                break
            except urllib.error.URLError:
                time.sleep(.1)
        else:
            raise TimeoutError("Local server did not start")
        runner = api("runners")[0]["id"]
        worker = api("employees", dict(name="Sam", title="Developer"))["id"]
        reviewer = api("employees", dict(name="Ava", title="Reviewer"))["id"]
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM"), args=["--disable-webgl"])
            paths = {}
            try:
                for width in (375, 1360):
                    page = browser.new_page(viewport={"width": width, "height": 812}, reduced_motion="reduce")
                    exercise(page, url, api, width, paths, runner, worker, reviewer)
                    page.close()
            finally:
                browser.close()
    finally:
        server.terminate()
        try:
            server.wait(10)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as home:
        run(home)
