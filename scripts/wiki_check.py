"""Exercise one-shot owner consent through a real local process adapter."""
import json
from pathlib import Path
import time

from playwright.sync_api import expect


def exercise_wiki(browser, url, api, runner, worker, reviewer):
    adapter = dict(runnerId=runner, adapter="wiki-actor")
    control = "runners/" + runner + "/control"
    for width, book in [(375, ""), (1360, ""), (375, "employee-" + worker), (1360, "company")]:
        title = ("Runbook " if book else "Room ") + str(width)
        check = dict(executable="node", args=["-e", "require('node:fs').accessSync('swarm-demo/direct.txt')"])
        setup = dict(name=title, repository="local", branch="main", objective="Write a report", constraints="",
                     lead=adapter, runnerIds=[runner], publisherId=runner, limits=dict(attempts=2, minutes=5),
                     direct=dict(employeeId=worker, acceptance=["Report exists"], check=check))
        path = "projects/" + api("projects", setup)["id"]

        def wait_for(phase):
            for _ in range(200):
                view = api(path)
                if view["project"]["phase"] == phase:
                    return view
                if view["project"]["phase"] == "blocked":
                    raise AssertionError([j.get("error") for j in view["jobs"]])
                time.sleep(.25)
            raise TimeoutError(phase)

        revision = wait_for("review")["revisions"][0]["id"]
        api(control, dict(paused=True, version=api(control)["version"]))
        api(path + "/approve", dict(revisionId=revision, people=[dict(roleId="assignee", employeeId=worker)],
                                    review=dict(employeeId=reviewer, **adapter)))
        page = browser.new_page(viewport={"width": width, "height": 812}, reduced_motion="reduce")
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.set_default_timeout(8000)
        page.goto(url + "/" + path)

        def press(name):
            button = page.get_by_role("button", name=name, exact=True)
            expect(button).to_be_enabled()
            button.press("Enter")

        press("Wiki")
        picker = page.get_by_role("combobox", name="Knowledge source")
        if book:
            picker.select_option(book)
            expect(page.get_by_role("heading", name="Project wiki")).to_have_count(0)
        press("New page")
        expect(picker).to_be_disabled()
        page.get_by_label("Page title").fill("Guide")
        page.get_by_label("Source", exact=True).fill("Team record")
        body = "Private guide for " + title
        page.get_by_label("Page text").fill(body)
        press("Save proposal")
        page.once("dialog", lambda dialog: dialog.accept())
        press("Verify page")
        sharing = page.get_by_role("region", name="Assignment sharing")

        if book:
            expect(page.get_by_text("Page verified.", exact=True)).to_be_visible()
            with page.expect_download() as saved:
                press("Export JSON")
            exported = json.loads(saved.value.path().read_text())["page"]
            assert exported["runbook"] == book and "projectId" not in exported and exported["body"] == body
            picker.select_option("")
            expect(page.get_by_text("No matching pages.", exact=False)).to_be_visible()
            picker.select_option("employee-" + reviewer)
            expect(sharing).to_contain_text("No available assignment here matches this runbook")
            expect(page.get_by_text(body, exact=True)).to_have_count(0)
            picker.select_option(book)
            page.get_by_label("Search this runbook").fill("private guide")
            press("Search")
            expect(page.get_by_text(body, exact=True)).to_be_visible()

        def choose():
            sharing.get_by_role("combobox", name="Verified page").select_option(index=1)
            sharing.get_by_role("combobox", name="Assignment").select_option(index=1)
            expect(sharing).to_contain_text(worker)
            expect(sharing).to_contain_text(runner)
            expect(sharing).to_contain_text("wiki-actor (process)")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")

        choose()
        page.once("dialog", lambda dialog: dialog.dismiss())
        press("Share for one attempt")
        assert not api(path + "/wiki/sharing")["recipients"][0].get("pending")
        for revoke in (True, False):
            page.once("dialog", lambda dialog: dialog.accept())
            press("Share for one attempt")
            expect(sharing).to_contain_text("Pending")
            if revoke:
                press("Revoke sharing")
                expect(sharing).to_contain_text("Sharing revoked.")
                choose()
        api(control, dict(paused=False, version=api(control)["version"]))
        view = wait_for("delivered")
        assert body not in json.dumps(view)
        assert [j["mode"] for j in view["jobs"]] == ["inspect", "implement", "review", "deliver"]
        for name in ("project.json", "history.jsonl", "town-hall.jsonl", "START_HERE.md"):
            assert body not in Path(view["project"]["packagePath"], name).read_text()
        assert not errors, errors
        print(title, "dismissed, revoked, shared with worker only and verified local delivery")
        page.close()
