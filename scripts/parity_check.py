"""Run identical local assignments through two real UI paths to verified delivery."""
from pathlib import Path
import subprocess
import time

from playwright.sync_api import expect


def tab_to(page, target):
    expect(target).to_be_visible()
    for _ in range(60):
        if target.evaluate("el => el === document.activeElement"):
            return
        page.keyboard.press("Tab")
    raise AssertionError("Keyboard focus never reached " + str(target))


def exercise_parity(browser, url, api, runner, worker, reviewer, office):
    title = "Recover the report"
    adapter = dict(runnerId=runner, adapter="retry-actor")
    check = dict(executable="node", args=["-e", "require('node:fs').accessSync('swarm-demo/direct.txt')"])
    setup = dict(name=title, repository="local", branch="main", objective="Write the report title", constraints="",
                 lead=adapter, runnerIds=[runner], publisherId=runner, limits=dict(attempts=3, minutes=5),
                 direct=dict(employeeId=worker, acceptance=["Title is present"], check=check))
    project = api("projects", setup)["id"]
    path = "projects/" + project

    def wait_for(phase):
        for _ in range(200):
            view = api(path)
            if view["project"]["phase"] == phase:
                return view
            time.sleep(.25)
        raise TimeoutError((phase, [(j["mode"], j["status"], j["error"]) for j in view["jobs"]]))

    revision = wait_for("review")["revisions"][0]["id"]
    api(path + "/approve", dict(revisionId=revision, people=[dict(roleId="assignee", employeeId=worker)],
                                review=dict(employeeId=reviewer, **adapter)))
    failed = wait_for("blocked")
    job = next(j for j in failed["jobs"] if j["mode"] == "implement")
    assert job["status"] == "failed" and job["attempt"] == 1
    page = browser.new_page(viewport={"width": 1366, "height": 960}, reduced_motion="reduce")
    page.set_default_timeout(18000)
    errors, writes = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: writes.append((request.url, request.post_data_json))
            if request.method == "POST" else None)
    if office:
        page.goto(url + "/" + path)
        page.get_by_role("button", name="Office", exact=True).click()
        page.get_by_role("button", name="3D room", exact=True).click()
        expect(page.get_by_role("group", name="Office camera")).to_be_visible()
        screen = page.locator(".wall-screen")
        page.wait_for_function("document.querySelector('.wall-screen')?.style.transform")
        expect(screen).to_be_in_viewport()
        # The HTML overlay is transparent to clicks. Hit the underlying 3D wall.
        bounds = screen.bounding_box()
        page.mouse.click(bounds["x"] + bounds["width"] / 2, bounds["y"] + bounds["height"] / 2)
        wall = page.get_by_role("dialog", name="Team wall")
        wall.get_by_role("link", name=title, exact=True).click()
    else:
        page.goto(url + "/board")
        card = page.get_by_label("Company tasks").get_by_role("button", name=title, exact=True)
        tab_to(page, card)
        page.keyboard.press("Enter")
        expect(page.locator("canvas")).to_have_count(0)
    dialog = page.get_by_role("dialog", name=title, exact=True)
    expect(dialog).to_contain_text("Blocked assignment")
    expect(dialog).to_contain_text("Sam")
    expect(dialog).to_contain_text("Attempt 1")
    assert page.url.endswith("/" + path + "#task/" + revision + "/direct"), page.url
    if not office:
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        for target in [page.get_by_role("button", name="Activity", exact=True),
                       page.get_by_role("button", name="Replay history")]:
            tab_to(page, target)
            page.keyboard.press("Enter")
        history = page.get_by_role("dialog", name="Project replay")
        expect(history.get_by_label("Recorded state")).to_contain_text("Attempt 1")
        tab_to(page, history.get_by_role("link", name="Inspect current failure"))
        page.keyboard.press("Enter")
        expect(history).not_to_be_visible()
        expect(dialog).to_contain_text("Blocked assignment")
        assert page.url.endswith("#task/" + revision + "/direct")
        assert not writes, writes
        print("Recovered the current failure from replay without submitting a retry")
    retry = dialog.get_by_role("button", name="Retry assignment")
    if office:
        retry.click()
    else:
        tab_to(page, retry)
        page.keyboard.press("Enter")
    expect(dialog).to_have_count(0)
    view = wait_for("delivered")
    expect(page.locator(".status.delivered").first).to_be_visible(timeout=10000)
    assert writes == [(url + "/api/v1/" + path + "/retry", dict(jobId=job["id"], attempt=1))], writes
    result = view["project"]
    assert result["budget"]["used"] == 3
    jobs = [(j["mode"], j["status"], j["attempt"]) for j in view["jobs"]]
    assert jobs == [("inspect", "done", 1), ("implement", "done", 2), ("review", "done", 1), ("deliver", "done", 1)], jobs
    submitted, review = view["jobs"][1:3]
    assert submitted["result"]["sha"] == review["result"]["sha"]
    assert len(review["result"]["criteria"]) == 1
    assert all(item["passed"] for item in review["result"]["criteria"])
    card, = api("board")
    assert card["state"] == "done" and card["employeeId"] == worker and card["attempt"] == 2
    delivery = result["delivery"]
    repository = Path(result["packagePath"], "repository")

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=repository, text=True).strip()

    sha = git("rev-parse", delivery["branch"])
    assert sha == delivery["sha"]
    assert git("show", sha + ":swarm-demo/direct.txt") == "Swarm demonstration · " + title
    tree = git("rev-parse", sha + "^{tree}")
    assert not errors, errors
    print("3D wall" if office else "Keyboard board", "one retry, verified delivery", sha, "tree", tree)
    return jobs, card["state"], result["budget"]["used"], review["result"]["criteria"], delivery["checks"], tree
