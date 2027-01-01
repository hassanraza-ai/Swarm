"""Run after npm run build, with Python Playwright and Chromium installed.

Starts a disposable loopback server and local reference runner. All projects,
employee permissions and Git commits stay under a temporary SWARM_HOME.
Set CHROMIUM to use an existing Chromium executable. Pass --teams to test
reusing a roster across managed projects instead of direct assignments.
"""

import argparse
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
    # A second owner tab reviews the queue while the first tab approves work.
    owner = page.context.browser.new_page(viewport=page.viewport_size, reduced_motion="reduce")
    owner.set_default_timeout(15000)
    owner.on("pageerror", lambda error: errors.append(str(error)))
    owner.goto(url)
    button = lambda name: owner.get_by_role("button", name=name, exact=True)
    control = api("workspace")["control"]
    button("Pause company").press("Enter")
    expect(owner.get_by_text("No pending work.", exact=True)).to_be_visible()
    owner.keyboard.press("Escape")
    assert api("workspace")["control"] == control
    # Simulate a failed preview read. Emergency pause still reaches the real server.
    owner.route("**/api/v1/company/control", lambda route: route.fulfill(
        status=503, json={"error": "unavailable"}), times=1)
    button("Pause company").press("Enter")
    expect(owner.get_by_text("Could not load the affected work.")).to_be_visible()
    button("Pause all rooms").press("Enter")
    button("Resume company").press("Enter")
    expect(owner.get_by_text("No pending work.", exact=True)).to_be_visible()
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
    impact = owner.get_by_role("dialog", name="Resume all rooms?")
    button("Resume all rooms").press("Enter")
    expect(impact).to_contain_text("The affected work changed")
    expect(button("Resume all rooms")).to_be_disabled()
    assert api("workspace")["control"]["paused"]
    button("Refresh preview").press("Enter")
    impact.locator("summary").press("Enter")
    expect(impact).to_contain_text(title)
    expect(impact).to_contain_text("Sam")
    expect(impact).to_contain_text("Agent attempts left · " + ("2 of 2" if independent else "1 of 1"))
    assert impact.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    button("Resume all rooms").press("Enter")
    expect(button("Pause company")).to_be_visible()
    owner.close()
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
    page.get_by_role("button", name="Activity", exact=True).press("Enter")
    replay = page.get_by_role("button", name="Replay history")
    replay.press("Enter")
    snapshot = dialog.get_by_role("region", name="Recorded state")
    expect(snapshot).to_contain_text(project["delivery"]["sha"])
    expect(snapshot).to_contain_text("Sam")
    assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    slider = dialog.get_by_role("slider")
    slider.press("Home")
    expect(snapshot).not_to_contain_text(project["delivery"]["sha"])
    slider.press("End")
    expect(snapshot).to_contain_text(project["delivery"]["sha"])
    page.keyboard.press("Escape")
    expect(replay).to_be_focused()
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


def exercise_team(page, url, api, width, runner, worker, reviewer):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(15_000)
    source = width == 375
    setup = dict(name="Source" if source else "Destination", repository="local", branch="main",
                 objective="Private source note" if source else "Prepare a demo", constraints="",
                 lead=dict(runnerId=runner, adapter="reference"), runnerIds=[runner], publisherId=runner,
                 limits=dict(attempts=20, minutes=5))
    path = "projects/" + api("projects", setup)["id"]

    def wait_phase(*phases):
        for _ in range(300):
            view = api(path)
            if view["project"]["phase"] in phases:
                return view
            time.sleep(.25)
        raise TimeoutError(f"Expected {phases}, last phase {view['project']['phase']}")

    project = wait_phase("owner_input")["project"]
    api(path + "/answer", dict(questionJob=project["questionJob"], answer="Yes"))
    wait_phase("review")
    page.goto(url + "/" + path)
    page.get_by_role("button", name="View plan").click()
    page.get_by_text("Saved teams", exact=True).click()
    writer = page.get_by_label("Employee for Writer 1")
    if source:
        writer.select_option(worker)
        page.get_by_label("Team name").fill("Delivery crew")
        page.get_by_label("Suggested reviewer").select_option(reviewer)
        page.get_by_role("button", name="Save current team").click()
        expect(page.get_by_text("Saved Delivery crew for this workspace.")).to_be_visible()
        templates = api("team-templates")
        assert len(templates) == 1 and "Private source" not in str(templates)
        assert set(templates[0]) == {"id", "name", "members", "reviewerId"}
        assert templates[0]["members"] == [worker] and templates[0]["reviewerId"] == reviewer
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        api(path + "/cancel", {})
        assert not errors, errors
        print(width, "saved team, cancelled source")
        return

    # Open approval once, reload, then explicitly map and approve again.
    for iteration in range(2):
        page.get_by_label("Workspace teams").select_option(label="Delivery crew")
        page.get_by_label("Assign Writer 1").select_option(worker)
        page.get_by_label("Assign Writer 2").select_option("-")
        page.get_by_role("button", name="Check and fill assignments").click()
        expect(page.get_by_text("Draft assignments updated.", exact=False)).to_be_visible()
        expect(writer).to_have_value(worker)
        current = api(path)
        assert current["project"]["phase"] == "review" and not current["assignments"]
        assert "Private source" not in str(current)
        page.get_by_role("button", name="Review and start").click()
        dialog = page.locator("dialog[open]")
        expect(dialog.get_by_label("Reviewer")).to_have_value(reviewer)
        start = dialog.get_by_role("button", name="Approve revision 1 and start")
        assert start.is_disabled()
        dialog.get_by_label("Review computer").select_option(index=1)
        if iteration == 0:
            page.reload()
            expect(writer).to_have_value("")
            page.get_by_text("Saved teams", exact=True).click()
        else:
            with page.expect_response(lambda r: r.url.endswith("/approve")) as response:
                start.click()
            assert response.value.ok, response.value.text()
    result = wait_phase("delivered", "blocked")
    assert result["project"]["phase"] == "delivered", result["jobs"]
    assert len([j for j in result["jobs"] if j["mode"] == "review" and j["status"] == "done"]) == 3
    assert result["reviewer"]["id"] == reviewer and result["assignments"][0]["id"] == worker
    assert not errors, errors
    print(width, "delivered with 3 independent reviews", result["project"]["delivery"]["sha"])


def run(home, teams):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    url = f"http://127.0.0.1:{port}"

    def api(path, data=None):
        request = urllib.request.Request(url + "/api/v1/" + path,
            data=json.dumps(data).encode() if data is not None else None,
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
                    if teams:
                        exercise_team(page, url, api, width, runner, worker, reviewer)
                    else:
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
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--teams", action="store_true")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as home:
        run(home, args.teams)
