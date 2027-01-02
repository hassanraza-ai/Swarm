"""Run after npm run build, with Python Playwright and Chromium installed.

Starts a disposable loopback server and local reference runner. All projects,
employee permissions and Git commits stay under a temporary SWARM_HOME.
Set CHROMIUM to use an existing Chromium executable. Pass --teams to test
reusing a roster across managed projects instead of direct assignments.
Pass --meetings to exercise the Town Hall relay during direct assignments.
Pass --revisions to compare multiple proposals with the last approved plan.
Pass --retirement to check employee retirement and paused restoration.
Pass --freshness to time Town Hall posts across two browser sessions.
Pass --parity to recover the same failed assignment via the 3D wall and keyboard-only board.
Pass --wiki to share a reference with one worker and exclude the reviewer.
Pass --compare to test one passing solution, a tie and a comparison with no passing submissions.
Pass --floor to test five rooms in 3D and 2D using software WebGL.
"""

import argparse
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.request

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def exercise_usage(page, url, api, width, department=None):
    page.goto(url + "/employees")
    panel = page.locator("details.staff-usage")
    panel.locator("summary").press("Enter")
    report = api("departments/usage")
    expect(panel.get_by_role("heading", name="All recorded runs")).to_be_visible()
    expect(panel).to_contain_text("Cost unknown")
    switch = panel.get_by_role("combobox", name="Group attempts by")
    switch.select_option("projects")
    expect(panel.locator("article")).to_have_count(len(report["projects"]))
    switch.select_option("departments")
    expect(panel).to_contain_text("No department assignment")
    if department:
        expect(panel.locator("article").filter(has_text=department)).to_contain_text("6 attempts")
    switch.select_option("employees")
    expect(panel).to_contain_text("Sam")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    print(width, "staff history checked across three views", report["used"])


def exercise_board_sync(page, url, api, title):
    # Simulate the board being one run ahead until the next real poll.
    cards = api("board")
    current = next(card for card in cards if card["title"] == title)
    assert current["generation"] == 1
    current.update(generation=2, title="Wrong generation")
    pattern = "**/api/v1/board"
    page.route(pattern, lambda route: route.fulfill(json=cards))
    page.goto(url)
    page.get_by_role("navigation", name="Select a room").get_by_role("button", name=title).click()
    summary = page.get_by_role("region", name="Selected room")
    expect(summary).to_contain_text("Updating tasks for this run")
    expect(summary).not_to_contain_text("Wrong generation")
    page.keyboard.press("Control+k")
    page.get_by_label("Find a project or task").fill("wrong generation")
    picker = page.get_by_role("dialog", name="Switch room")
    expect(picker).to_contain_text("Updating tasks for changed runs")
    expect(picker.get_by_role("button", name="Wrong generation")).to_have_count(0)
    page.keyboard.press("Escape")
    page.goto(url + "/board")
    expect(page.get_by_text("Updating changed runs.", exact=False)).to_be_visible()
    expect(page.locator(".board .card-title")).to_have_count(len(cards) - 1)
    page.unroute(pattern)
    expect(page.locator(".board .card-title")).to_have_count(len(cards), timeout=10000)
    expect(page.locator(".board")).to_contain_text(title)
    print(title, "board rollover and recovery passed")


def exercise_finance(page, url, api, width, title, meetings):
    page.goto(url)
    report = page.get_by_role("dialog", name="Company usage")
    page.route("**/api/v1/company/usage", lambda route: route.fulfill(status=503, json={"error": "unavailable"}), times=1)
    page.get_by_role("button", name="Company usage").press("Enter")
    expect(report).to_contain_text("Usage unavailable")
    report.get_by_role("button", name="Retry").press("Enter")
    expect(report).to_contain_text("Cost unknown")
    expect(report).to_contain_text("1 attempt used" if width == 375 else "3 attempts used")
    assert api("company/usage")["used"] == (1 if width == 375 else 3)
    group = report.get_by_label("Group by")
    group.select_option(label="Providers")
    expect(report).to_contain_text("Custom process" if meetings else "Offline demo")
    expect(report).to_contain_text("No usage reported")
    group.select_option(label="Employees")
    expect(report).to_contain_text("Sam")
    if width != 375:
        expect(report).to_contain_text("Ava")
    group.select_option(label="Rooms")
    assert report.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    if width != 375:
        # A recorded zero on one attempt must not imply all three were free.
        page.keyboard.press("Escape")
        launch = page.get_by_role("button", name="Company usage")
        expect(launch).to_be_focused()
        measured = {**api("company/usage"), "metrics": {"estimateUsd": {"value": 0, "reports": 1}}}
        page.route("**/api/v1/company/usage", lambda route: route.fulfill(json=measured), times=1)
        launch.press("Enter")
        expect(report).to_contain_text("Estimated USD 0")
        expect(report).to_contain_text("No estimate for 2 of 3 attempts")
    page.route("**/api/v1/company/digest", lambda route: route.fulfill(status=503, json={"error": "unavailable"}), times=1)
    report.get_by_role("button", name="Daily digest").press("Enter")
    expect(report).to_contain_text("Digest unavailable")
    report.get_by_role("button", name="Retry").press("Enter")
    digest = report.get_by_role("region", name="Daily digest")
    expect(digest).to_contain_text("Runs delivered · " + ("1" if width == 375 else "2"))
    expect(digest).to_contain_text("Cost unknown")
    assert report.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    report.get_by_role("button", name="Latest runs").press("Enter")
    expect(report.get_by_label("Group by")).to_be_visible()
    report.get_by_role("button", name="Daily digest").press("Enter")
    digest.get_by_role("button", name=title, exact=True).press("Enter")
    expect(page.get_by_role("region", name="Agent budget")).to_contain_text(
        "1 of 1 used" if width == 375 else "2 of 2 used")
    print(width, "company usage, retry and room navigation passed")


def exercise_department(page, url, api, width, worker, reviewer):
    page.goto(url + "/employees")
    panel = page.locator(".departments")
    if width == 375:
        panel.get_by_role("button", name="New department").click()
        panel.get_by_label("Department name").fill("Platform")
        panel.get_by_label("Director").select_option(reviewer)
        panel.get_by_role("checkbox", name="Sam · Developer").check()
    else:
        panel.get_by_role("button", name="Edit roster").click()
        panel.get_by_label("Director").select_option(worker)
        panel.get_by_role("checkbox", name="Ava · Reviewer").uncheck()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    with page.expect_response(lambda r: r.url.endswith("/departments") and r.request.method == "POST") as saved:
        panel.get_by_role("button", name="Save department").click()
    assert saved.value.ok, saved.value.text()
    roster = api("departments")[0]
    assert roster["director"] == (reviewer if width == 375 else worker)
    assert len(roster["members"]) == (2 if width == 375 else 1)
    panel.get_by_role("button", name="Open department board").click()
    expect(page.get_by_role("combobox", name="Department", exact=True)).to_have_value(roster["id"])
    expect(page.locator(".board .card-title")).to_have_count(1 if width == 375 else 2)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    page.get_by_role("combobox", name="Project", exact=True).select_option(label="Direct demo 375")
    expect(page.locator(".board .card-title")).to_have_count(1)
    expect(page.locator(".board .card-title")).to_have_text("Direct demo 375")
    if width != 375:
        page.goto(url + "/employees")
        panel.get_by_role("button", name="Edit roster").click()
        page.once("dialog", lambda dialog: dialog.accept())
        with page.expect_response(lambda r: r.url.endswith("/departments") and r.request.method == "POST") as archive:
            panel.get_by_role("button", name="Archive department").click()
        assert archive.value.ok and not api("departments")
        assert len(api("board")) == 2
    print(width, "department roster and project filters passed")
    exercise_usage(page, url, api, width)


def exercise_meeting(page, api, path):
    page.get_by_role("button", name="Town Hall", exact=True).click()
    panel = page.locator("details.meetings")
    panel.locator("summary").first.click()
    panel.get_by_label("Agenda").fill("Choose verification")
    panel.get_by_label("Expected artifact").fill("Verification note")
    panel.get_by_label("Sam · Assignee").check()
    panel.get_by_role("button", name="Open first round").click()
    expect(panel).to_contain_text("Use a title check", timeout=12000)
    panel.get_by_text("Ask another question", exact=True).click()
    panel.get_by_label("Next question").fill("Which line?")
    panel.get_by_role("button", name="Open next round").click()
    expect(panel).to_contain_text("Compare the first line", timeout=12000)
    expect(panel.get_by_text("Ask another question", exact=True)).to_have_count(0)
    panel.get_by_text("Record a decision", exact=True).click()
    panel.get_by_label("Decision", exact=True).fill("Use title")
    panel.get_by_label("Dissent").fill("No objections received")
    panel.get_by_label("Artifact or evidence").fill("Verification note from both rounds")
    panel.get_by_label("Follow-up owner").select_option("assignee")
    panel.get_by_label("Follow-up task").select_option("direct")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    panel.get_by_role("button", name="Save and close meeting").click()
    expect(panel).to_contain_text("decided")
    record = api(path)["meetings"][0]
    assert record["outcome"]["task"] == "direct"
    assert [len(r["replies"]) for r in record["rounds"]] == [1, 1]
    panel.get_by_role("link").click()
    expect(page.locator("dialog[open]")).to_contain_text("Sam")
    page.locator("dialog[open]").get_by_role("button", name="Close", exact=True).click()


def exercise(page, url, api, width, paths, runner, worker, reviewer, meetings):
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
    proposal = view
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
    # Keep an employee preview open while approval creates a queued job.
    staff = page.context.browser.new_page(viewport=page.viewport_size, reduced_motion="reduce")
    staff.on("pageerror", lambda error: errors.append(str(error)))
    staff.goto(url + "/employees")
    staff.get_by_role("button", name="Sam Developer").click()
    staff_button = lambda name: staff.get_by_role("button", name=name, exact=True)
    staff.route("**/api/v1/employees/*/impact", lambda route: route.fulfill(
        status=503, json={"error": "unavailable"}), times=1)
    staff_button("Pause assignments").click()
    expect(staff_button("Confirm pause")).to_be_disabled()
    staff.once("dialog", lambda prompt: prompt.accept())
    staff_button("Pause without preview").click()
    staff_button("Resume assignments").click()
    expect(staff_button("Pause without preview")).to_have_count(0)
    staff_button("Confirm resume").click()
    staff_button("Pause assignments").click()
    preview = staff.get_by_role("dialog", name="Pause assignments?")
    expect(preview).to_contain_text("No running or queued assignments.")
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
    staff_button("Confirm pause").press("Enter")
    expect(preview).to_contain_text("Assignments or employee settings changed")
    expect(staff_button("Confirm pause")).to_be_disabled()
    staff_button("Refresh preview").click()
    expect(preview).to_contain_text(title)
    expect(preview).to_contain_text("1 queued")
    assert preview.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    staff_button("Confirm pause").click()
    staff_button("Resume assignments").click()
    expect(staff.get_by_role("dialog", name="Resume assignments?")).to_contain_text(title)
    staff.keyboard.press("Escape")
    person = "employees/" + worker
    assert api(person + "/impact")["paused"]
    staff_button("Resume assignments").click()
    staff_button("Confirm resume").click()
    expect(staff_button("Pause assignments")).to_be_visible()
    assert not api(person + "/impact")["paused"]
    assert api("workspace")["control"]["paused"]
    # Open the same employee from the assignment rather than the directory.
    # A company pause keeps the job queued throughout both reviews.
    staff.goto(url + "/" + path)
    staff_button("Office").click()
    staff_button("2D desks").press("Enter")
    profile = staff.get_by_role("region", name="Employee assignment")
    expect(profile).to_contain_text(worker[:8])
    expect(profile).to_contain_text("Reports to")
    profile.get_by_role("button", name="Pause assignments").click()
    expect(preview).to_contain_text(title)
    staff_button("Confirm pause").click()
    expect(profile).to_contain_text("New assignments paused across rooms")
    assert api(person + "/impact")["paused"]
    profile.get_by_role("button", name="Resume assignments").click()
    staff_button("Confirm resume").click()
    expect(profile.get_by_role("button", name="Pause assignments")).to_be_visible()
    assert not api(person + "/impact")["paused"]
    assert api("workspace")["control"]["paused"]
    assert staff.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    staff.close()
    print(width, "stale employee preview, pause, cancel and resume under company hold passed")
    # Hold one computer across a company resume and selective pause.
    if not meetings:
        pc = page.context.browser.new_page(viewport=page.viewport_size, reduced_motion="reduce")
        pc.on("pageerror", lambda error: errors.append(str(error)))
        pc.goto(url + "/runners")
        pause = pc.get_by_role("button", name="Pause computer", exact=True)
        resume = pc.get_by_role("button", name="Resume computer", exact=True)
        before = api("runners")[0]["control"]
        pause.click()
        queue = pc.get_by_role("dialog", name="Pause computer?")
        expect(queue).to_contain_text("Company hold")
        queue.locator("summary").press("Enter")
        expect(queue).to_contain_text("Agent attempts left")
        expect(queue).to_contain_text(title)
        expect(queue).to_contain_text("Sam")
        assert queue.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        pc.keyboard.press("Escape")
        expect(queue).not_to_be_visible()
        assert api("runners")[0]["control"] == before
        pause.click()
        queue.get_by_role("button", name="Pause computer", exact=True).press("Enter")
        expect(resume).to_be_visible()
        assert api("runners")[0]["control"] == dict(paused=True, version=before["version"] + 1)
        assert pc.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    button("Resume all rooms").press("Enter")
    expect(button("Pause company")).to_be_visible()
    if meetings:
        owner.close()
        exercise_meeting(page, api, path)
    else:
        target = created.json()["id"] + "/1"
        # Resolve the command in a project without losing the current route.
        owner.goto(url.rstrip("/") + "/" + path)
        expect(owner.get_by_role("button", name="Switch room")).to_be_visible()
        owner.keyboard.press("Control+k")
        command = owner.get_by_label("Find a project or task")
        command.fill("pause all except missing")
        expect(owner.get_by_text("No matching commands or eligible runs.")).to_be_visible()
        command.press("Enter")
        expect(command).to_be_focused()
        command.fill("pause all except " + title)
        option = owner.get_by_role("button", name="Pause all except " + title)
        expect(option).to_be_visible()
        command.press("ArrowDown")
        expect(option).to_be_focused()
        if not independent:
            # Simulate a run finishing between the search result and the fresh preview.
            finished = {**api("workspace")["control"], "selective": True, "rooms": [], "preview": "0" * 64}
            owner.route("**/api/v1/company/control", lambda route: route.fulfill(json=finished), times=1)
        option.press("Enter")
        expect(owner.get_by_label("Keep one run active")).to_have_value(target)
        assert not api("workspace")["control"]["paused"]
        if not independent:
            expect(owner.get_by_text("Selected run unavailable.", exact=False)).to_be_visible()
            expect(button("Pause other rooms")).to_be_disabled()
            expect(button("Pause all rooms")).to_have_count(0)
            owner.keyboard.press("Escape")
            assert owner.url.endswith(path)
            assert not api("workspace")["control"]["paused"]
            owner.goto(url)
            button("Pause company").press("Enter")
            owner.get_by_label("Keep one run active").select_option(target)
        selective = owner.get_by_role("dialog", name="Pause other rooms?")
        expect(selective).to_contain_text(title + " · Run 1")
        assert selective.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        expect(button("Pause other rooms")).to_be_enabled()
        button("Pause other rooms").press("Enter")
        expect(owner.get_by_role("heading", name="Selective pause")).to_be_visible()
        assert api("workspace")["control"]["keep"]["id"] == created.json()["id"]
        resume.click()
        queue = pc.get_by_role("dialog", name="Resume computer?")
        confirm = queue.get_by_role("button", name="Resume computer", exact=True)
        expect(confirm).to_be_enabled()
        expect(queue).to_contain_text("1 queued")
        expect(queue).not_to_contain_text("Company hold")
        late = api("projects", dict(name="New work", repository="local", branch="main", objective="Hold",
            constraints="", lead=dict(runnerId=runner, adapter="reference"), runnerIds=[runner], publisherId=runner,
            limits=dict(attempts=1, minutes=5)))
        work = next(job for job in api(path)["jobs"] if job["mode"] == "implement")
        assert work["status"] == "queued" and work["attempt"] == 0
        confirm.press("Enter")
        expect(queue).to_contain_text("The affected work changed")
        expect(confirm).to_be_disabled()
        assert api("runners")[0]["control"]["paused"]
        queue.get_by_role("button", name="Refresh preview").press("Enter")
        expect(queue).to_contain_text("2 queued")
        expect(queue).to_contain_text("New work · Company hold")
        expect(queue).to_contain_text(title)
        assert queue.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        confirm.press("Enter")
        expect(pause).to_be_visible()
        assert api("runners")[0]["control"] == dict(paused=False, version=before["version"] + 2)
        pc.close()
        print(width, "computer pause, selective hold and resume passed")
    for _ in range(180):
        view = api(path)
        if view["project"]["phase"] in ("delivered", "blocked"):
            break
        time.sleep(.25)
    project = view["project"]
    assert project["phase"] == "delivered", view["jobs"]
    if not meetings:
        held = "projects/" + late["id"]
        assert api(held)["jobs"][0]["attempt"] == 0
        button("Pause company").press("Enter")
        button("Pause all rooms").press("Enter")
        expect(owner.get_by_role("heading", name="Company paused")).to_be_visible()
        assert "keep" not in api("workspace")["control"]
        api(held + "/cancel", {})
        owner.keyboard.press("Control+k")
        command.fill("> resume")
        command.press("Enter")
        expect(owner.get_by_text("No pending work.", exact=True)).to_be_visible()
        assert api("workspace")["control"]["paused"]
        expect(button("Resume all rooms")).to_be_enabled()
        button("Resume all rooms").press("Enter")
        expect(owner.get_by_role("heading", name="Company paused")).to_have_count(0)
        assert not api("workspace")["control"]["paused"]
        owner.close()
    assert project["budget"]["used"] == (2 if independent else 1)
    modes = ["inspect", "implement"] + (["review"] if independent else []) + ["deliver"]
    assert [job["mode"] for job in view["jobs"]] == modes
    assert view["assignments"][0]["id"] == worker
    page.get_by_role("button", name="Activity", exact=True).press("Enter")
    report = page.get_by_role("region", name="Run outcomes")
    expect(report).to_contain_text(project["delivery"]["sha"])
    expect(report.locator("dd")).to_have_text(
        ["1 / 1", "1", "100%", "0%"] if independent else ["0 / 1", "0", "—", "—"])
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
    history_profile = page.get_by_role("region", name="Employee assignment")
    expect(history_profile).to_contain_text(worker[:8])
    expect(history_profile.get_by_role("button")).to_have_count(0)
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
    if not meetings:
        from delivery_check import exercise_delivery
        exercise_delivery(page.context.browser, url, width, proposal, view)
        exercise_board_sync(page, url, api, title)
    exercise_finance(page, url, api, width, title, meetings)
    exercise_department(page, url, api, width, worker, reviewer)
    if meetings:
        from output_check import exercise_outputs
        exercise_outputs(page, url, api, width, view)
    if meetings and width == 375:
        from phone_link import exercise_link
        exercise_link(page.context.browser, url, api, view)
    if meetings:
        from output_check import exercise_routine
        exercise_routine(page, url, api, width, view)
    assert not errors, errors
    print(width, modes, project["delivery"]["sha"])


def exercise_team(page, url, api, width, runner, worker, reviewer):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(15_000)
    from starter_check import hire_team, preview_subset
    source = width == 375
    starter = hire_team(page, url, api, width)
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
    preview_subset(page, api, path, starter)
    writer = page.get_by_label("Employee for Writer 1")
    if source:
        writer.select_option(worker)
        page.get_by_label("Team name").fill("Delivery crew")
        page.get_by_label("Suggested reviewer").select_option(reviewer)
        page.get_by_role("button", name="Save current team").click()
        expect(page.get_by_text("Saved Delivery crew for this workspace.")).to_be_visible()
        templates = [t for t in api("team-templates") if t != starter]
        assert len(templates) == 1 and "Private source" not in str(templates)
        assert set(templates[0]) == {"id", "name", "members", "reviewerId"}
        assert templates[0]["members"] == [worker] and templates[0]["reviewerId"] == reviewer
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        api(path + "/cancel", {})
        assert not errors, errors
        print(width, "saved team, cancelled source")
        return

    crew = api("departments", dict(type="create", roster=dict(
        name="Shipping", director=reviewer, members=[worker, reviewer])))
    # Open approval once, reload, then explicitly map and approve again.
    for iteration in range(2):
        page.get_by_label("Workspace teams").select_option(label="Delivery crew")
        page.get_by_label("Assign Writer 1").select_option(worker)
        page.get_by_label("Assign Writer 2").select_option("-" if iteration == 0 else worker)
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
        dialog.get_by_role("combobox", name="Assign to department").select_option(crew["id"])
        expect(dialog.get_by_label("Reviewer")).to_be_disabled()
        dialog.get_by_label("Review computer").select_option(index=1)
        if iteration == 0:
            expect(dialog).to_contain_text("Go back and assign")
            expect(start).to_be_disabled()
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
    assert result["revisions"][0]["department"]["id"] == crew["id"]
    assert result["revisions"][0]["department"]["director"] == reviewer
    exercise_usage(page, url, api, width, "Shipping")
    print(width, "delivered with 3 department director reviews", result["project"]["delivery"]["sha"])


def exercise_floor(browser, url, api, runner, worker):
    rooms = {}
    for name in ["Research", "Engineering", "Mobile", "Operations", "Customer success"]:
        check = dict(executable="node", args=["-e", "require('node:fs').accessSync('swarm-demo/direct.txt')"])
        setup = dict(name=name, repository="local", branch="main", objective="Check " + name, constraints="",
                     lead=dict(runnerId=runner, adapter="reference"), runnerIds=[runner], publisherId=runner,
                     limits=dict(attempts=1, minutes=5),
                     direct=dict(employeeId=worker, acceptance=["Title is present"], check=check))
        rooms[name] = api("projects", setup)["id"]
    for _ in range(240):
        if all(p["phase"] == "review" for p in api("projects")):
            break
        time.sleep(.25)
    assert all(p["phase"] == "review" for p in api("projects"))
    for width in (1366, 375):
        page = browser.new_page(viewport={"width": width, "height": 960}, reduced_motion="reduce")
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.set_default_timeout(18000)
        page.goto(url)

        def click(label):
            page.get_by_role("button", name=label, exact=True).click()

        click("3D floor")
        expect(page.locator(".lobby-map.mapped")).to_be_visible()
        labels = page.locator(".lobby-map button strong")
        expect(labels).to_have_count(4)
        page.wait_for_function("Array.from(document.querySelectorAll('.lobby-map button')).every(b => b.style.left)")
        first = labels.all_text_contents()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        for idx, name in enumerate(first):
            labels.nth(idx).click()
            expect(page.locator(".room-summary h2")).to_have_text(name)
        click("Next zone")
        expect(labels).to_have_count(1)
        name = labels.inner_text()
        assert set(first + [name]) == set(rooms)
        click("Open office →")
        page.wait_for_url(url + "/projects/" + rooms[name])
        expect(page.get_by_role("button", name="Office", exact=True)).to_have_attribute("aria-current", "page")
        click("HQ")
        expect(labels).to_have_count(1)
        click("Previous zone")
        expect(labels).to_have_text(first)
        labels.first.press("Enter")
        arrange = page.get_by_role("button", name="Arrange room", exact=True)
        arrange.press("Enter")
        dialog = page.get_by_role("dialog", name="Arrange room")
        position = dialog.get_by_role("combobox", name="Position")
        expect(position).to_be_focused()
        position.select_option(rooms[name])
        dialog.get_by_role("radio", name="Iris").check()
        expect(dialog.get_by_role("status")).to_contain_text(name)
        assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        page.keyboard.press("Escape")
        expect(labels).to_have_text(first)
        arrange.press("Enter")
        expect(position).to_have_value(rooms[first[0]])
        expect(dialog.get_by_role("radio", name="By position")).to_be_checked()
        expect(position).to_be_focused()
        position.select_option(rooms[name])
        dialog.get_by_role("radio", name="Iris").check()
        dialog.get_by_role("button", name="Apply layout").press("Enter")
        expect(labels).to_have_text([first[0]])
        chosen = page.locator('.lobby-map button[aria-pressed="true"]')
        expect(chosen).to_have_attribute("data-finish", "Iris")
        click("Previous zone")
        expect(labels).to_have_text([name] + first[1:])
        page.reload()
        expect(labels).to_have_text([name] + first[1:])
        click("Next zone")
        expect(labels).to_have_text([first[0]])
        expect(chosen).to_have_attribute("data-finish", "Iris")
        click("2D list")
        expect(page.locator("canvas")).to_have_count(0)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        assert not errors, errors
        expect(chosen).to_have_attribute("data-finish", "Iris")
        click("Resume project")
        page.wait_for_url(url + "/projects/" + rooms[first[0]])
        print(width, first, name, "3D and 2D zones, layout, reload, office routing passed")
        page.close()
    assert all(p["budget"]["used"] == 0 and p["phase"] == "review" for p in api("projects"))


def exercise_revisions(browser, url, api, runner, worker, reviewer):
    replacement = api("employees", dict(name="Sam", title="Developer"))["id"]

    def setup(number):
        check = dict(executable="node", args=["-e", "/*" + "x" * 180 + "*/", "check  " + str(number)])
        return dict(name="Revision demo", repository="local", branch="main", objective="Verify the heading",
                    constraints="", lead=dict(runnerId=runner, adapter="reference"), runnerIds=[runner],
                    publisherId=runner, limits=dict(attempts=1, minutes=5),
                    direct=dict(employeeId=worker if number == 1 else replacement, acceptance=["Criterion " + str(number)], check=check))

    path = "projects/" + api("projects", setup(1))["id"]

    def wait_for(phase):
        for _ in range(180):
            state = api(path)
            if state["project"]["phase"] == phase:
                return state["revisions"]
            time.sleep(.25)
        raise TimeoutError(state["jobs"])

    first = wait_for("review")[0]
    people = [dict(roleId="assignee", employeeId=worker)]
    # Cancel the approved run before dispatch, then supersede two proposals.
    control = "runners/" + runner + "/control"
    api(control, dict(paused=True, version=0))
    api(path + "/approve", dict(revisionId=first["id"], people=people,
        review=dict(employeeId=reviewer, runnerId=runner, adapter="reference")))
    people = [dict(roleId="assignee", employeeId=replacement)]
    api(path + "/cancel", {})
    api(control, dict(paused=False, version=1))
    for number in (2, 3, 4):
        api(path + "/revise", dict(feedback="Revise check", setup=setup(number)))
        revisions = wait_for("review")
        assert revisions[0]["number"] == number

    for width in (375, 1360):
        errors = []
        page = browser.new_page(viewport={"width": width, "height": 812}, reduced_motion="reduce")
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(url + "/" + path)
        page.get_by_role("button", name="View plan").press("Enter")
        open_review = page.get_by_role("button", name="Review and start")
        open_review.press("Enter")
        dialog = page.get_by_role("dialog", name="Review revision 4")
        comparison = dialog.get_by_role("region", name="Plan comparison")
        roster = dialog.get_by_role("region", name="Staffing comparison")
        expect(roster).to_contain_text("Staffing since approved revision 1")
        expect(roster).to_contain_text(worker)
        expect(roster).to_contain_text(replacement)
        expect(roster).to_contain_text("This proposal removes independent review.")
        dialog.get_by_role("combobox", name="Reviewer", exact=True).select_option(reviewer)
        expect(roster).to_contain_text("Choose a review computer")
        dialog.get_by_role("combobox", name="Review computer", exact=True).select_option(index=1)
        expect(roster).not_to_contain_text(reviewer)
        dialog.get_by_role("combobox", name="Reviewer", exact=True).select_option("")
        dialog.get_by_role("combobox", name="Reviewer", exact=True).select_option(reviewer)
        expect(dialog.get_by_role("combobox", name="Review computer", exact=True)).to_have_value("")
        dialog.get_by_role("combobox", name="Reviewer", exact=True).select_option("")
        picker = comparison.get_by_label("Compare against")
        expect(picker).to_have_value(first["id"])
        expect(comparison).to_contain_text("Changes since approved revision 1")
        expect(comparison).to_contain_text("check  1")
        expect(comparison).to_contain_text("check  4")
        task = comparison.locator("summary").filter(has_text="Task direct")
        task.press("Enter")
        expect(comparison.get_by_text("Criterion 1", exact=True)).to_be_visible()
        expect(comparison.get_by_text("Criterion 4", exact=True)).to_be_visible()
        assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        picker.select_option(revisions[1]["id"])
        expect(comparison).to_contain_text("Changes since unapproved draft 3")
        expect(comparison).to_contain_text("check  3")
        expect(roster).to_contain_text("This proposal removes independent review.")
        expect(comparison).not_to_contain_text("check  1")
        page.keyboard.press("Escape")
        expect(dialog).not_to_be_visible()
        open_review.press("Enter")
        expect(picker).to_have_value(first["id"])
        assert api(path)["project"]["phase"] == "review"
        if width == 1360:
            picker.select_option(revisions[2]["id"])
            with page.expect_response(lambda r: r.url.endswith("/approve")) as approved:
                dialog.get_by_role("button", name="Approve revision 4 and start").press("Enter")
            assert approved.value.ok, approved.value.text()
            assert approved.value.request.post_data_json == dict(revisionId=revisions[0]["id"], people=people)
            assert [row["approved"] for row in wait_for("delivered")] == [True, False, False, True]
            page.get_by_role("button", name="Activity", exact=True).press("Enter")
            report = page.get_by_role("region", name="Run outcomes")
            runs = report.get_by_label("Approved run")
            expect(runs.locator("option")).to_have_count(2)
            sha = api(path)["project"]["delivery"]["sha"]
            expect(report).to_contain_text(sha)
            runs.select_option(first["id"])
            expect(report).to_contain_text("Showing an earlier approved run")
            expect(report).not_to_contain_text(sha)
            expect(report).to_contain_text("No verified delivery")
            runs.select_option(revisions[0]["id"])
            expect(report).to_contain_text(sha)
            assert api(path)["project"]["phase"] == "delivered"
        assert not errors, errors
        print(width, "last approval, draft comparison and baseline reset passed")
        page.close()


def run(home, teams=False, meetings=False, floor=False, revisions=False, parity=None, freshness=False, wiki=False, compare=False, retirement=False):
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
    if meetings or parity or wiki or compare:
        if compare or wiki:
            actor = "compare-actor" if compare else "wiki-actor"
        else:
            actor = "retry-actor" if parity else "meeting-actor"
        config = Path(home, "providers.json")
        config.write_text(json.dumps([dict(name=actor, command=shutil.which("node"),
            args=[str(ROOT / "scripts" / (actor + ".mjs"))], modes=["implement", "review"])]))
        env.pop("SWARM_LOCAL_ADAPTER")
        env["SWARM_LOCAL_ADAPTERS_FILE"] = str(config)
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
            graphics = ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"]
            browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM"),
                                                 args=graphics if floor or parity == "office" else ["--disable-webgl"])
            paths = {}
            try:
                if compare:
                    from compare_check import exercise_compare
                    return exercise_compare(browser, url, api, runner, worker, reviewer)
                if wiki:
                    from wiki_check import exercise_wiki
                    return exercise_wiki(browser, url, api, runner, worker, reviewer)
                if retirement:
                    from retirement_check import exercise_retirement
                    return exercise_retirement(browser, url, api, worker)
                if freshness:
                    from activity_check import exercise_activity
                    return exercise_activity(browser, url, api, runner, worker)
                if parity:
                    from parity_check import exercise_parity
                    return exercise_parity(browser, url, api, runner, worker, reviewer, parity == "office")
                if revisions:
                    return exercise_revisions(browser, url, api, runner, worker, reviewer)
                if floor:
                    return exercise_floor(browser, url, api, runner, worker)
                for width in (375, 1360):
                    page = browser.new_page(viewport={"width": width, "height": 812}, reduced_motion="reduce")
                    if teams:
                        exercise_team(page, url, api, width, runner, worker, reviewer)
                    else:
                        exercise(page, url, api, width, paths, runner, worker, reviewer, meetings)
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
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--teams", action="store_true")
    mode.add_argument("--meetings", action="store_true")
    mode.add_argument("--compare", action="store_true")
    mode.add_argument("--wiki", action="store_true")
    mode.add_argument("--floor", action="store_true")
    mode.add_argument("--revisions", action="store_true")
    mode.add_argument("--freshness", action="store_true")
    mode.add_argument("--retirement", action="store_true")
    mode.add_argument("--parity", action="store_true")
    args = parser.parse_args()
    if args.parity:
        results = []
        for route in ("office", "keyboard"):
            with tempfile.TemporaryDirectory() as home:
                results.append(run(home, parity=route))
        assert results[0] == results[1], results
        print("Identical review, attempts, budget, verification checks, board status and delivered tree")
        raise SystemExit(0)
    with tempfile.TemporaryDirectory() as home:
        run(home, args.teams, args.meetings, args.floor, args.revisions, freshness=args.freshness, wiki=args.wiki, compare=args.compare,
            retirement=args.retirement)
