"""Check the project records panel against a real, disposable local project."""
import hashlib
import json
from playwright.sync_api import expect


def exercise_outputs(page, url, api, width, view):
    project = view["project"]
    path = "projects/" + project["id"]
    page.goto(url + "/" + path)
    page.get_by_role("button", name="Tools", exact=True).press("Enter")
    panel = page.get_by_role("region", name="Project deliverables")

    def press(label):
        panel.get_by_role("button", name=label, exact=True).press("Enter")

    press("New deliverable")
    panel.get_by_label("Deliverable title").fill("Release report")
    source = panel.get_by_label("Copy an agent message")
    source.select_option(index=1)
    text = panel.get_by_label("Deliverable content").input_value()
    assert text
    panel.get_by_label("Acceptance criteria").fill("Use the agent's exact message")
    press("Save version")
    first = panel.locator("details").filter(has_text="v1")
    first.locator("summary").press("Enter")
    expect(first).to_contain_text("Town Hall")
    first.get_by_label("Acceptance evidence").fill("Compared with the original message")
    page.once("dialog", lambda dialog: dialog.dismiss())
    press("Accept version")
    assert "acceptance" not in api(path + "/deliverables")["items"][0]
    page.once("dialog", lambda dialog: dialog.accept())
    press("Accept version")
    expect(first).to_contain_text("Accepted by")
    with page.expect_download() as content:
        press("Download content")
    saved = content.value.path().read_bytes()
    assert saved == text.encode()
    with page.expect_download() as receipt:
        press("Download receipt")
    item = json.loads(receipt.value.path().read_text())["deliverable"]
    assert item["projectId"] == project["id"]
    assert item["content"] == text and item["digest"] == hashlib.sha256(saved).hexdigest()
    assert item["acceptance"]["evidence"] == "Compared with the original message"
    press("Create revision")
    panel.get_by_role("combobox", name="Format").select_option("dataset")
    panel.get_by_label("Deliverable content").fill("invalid dataset")
    press("Save version")
    expect(panel).to_contain_text("Use a JSON array")
    panel.get_by_label("Deliverable content").fill('[{"title":"<i>safe text</i>"}]')
    panel.get_by_label("Acceptance criteria").fill("One data row")
    press("Save version")
    second = panel.locator("details").filter(has_text="v2")
    expect(second.locator("summary")).to_contain_text("Draft")
    second.locator("summary").press("Enter")
    expect(second).to_contain_text("<i>safe text</i>")
    expect(second.locator("i")).to_have_count(0)
    expect(first.locator("summary")).to_contain_text("Accepted · Archived")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    assert api(path)["project"]["delivery"] == project["delivery"]
    print(width, "verified agent source, acceptance, content digest, download and dataset revision")


def exercise_routine(page, url, api, width, view):
    from datetime import datetime, timedelta, timezone

    path = "projects/" + view["project"]["id"]
    endpoint = path + "/routine"
    assert not api(endpoint)["eligible"]
    api(path + "/apply", {})
    page.goto(url + "/" + path)
    page.get_by_role("button", name="Tools", exact=True).press("Enter")
    panel = page.get_by_role("region", name="Recurring work")
    date = datetime.now(timezone.utc) + timedelta(days=2)
    panel.get_by_label("First proposal (UTC)").fill(date.strftime("%Y-%m-%dT%H:%M"))
    panel.get_by_role("combobox", name="Repeat").select_option("1")
    panel.get_by_label("Number of proposals").fill("3")
    expect(panel).to_contain_text("First proposal in your time zone")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    panel.get_by_role("button", name="Schedule proposals").press("Enter")
    expect(panel).to_contain_text("Daily · 3 remaining")
    saved = api(endpoint)["routine"]
    assert saved["due"] == date.strftime("%Y-%m-%dT%H:%M:00.000Z")
    page.reload()
    page.get_by_role("button", name="Tools", exact=True).press("Enter")
    expect(panel).to_contain_text("Daily · 3 remaining")
    panel.get_by_role("button", name="Stop future proposals").press("Enter")
    expect(panel).to_contain_text("Future proposals are off.")
    assert api(endpoint)["routine"]["state"] == "stopped"
    assert api(path)["project"]["generation"] == 1
    print(width, "scheduled three UTC proposals, reloaded and stopped with no new assignment")
    if width == 1360:
        # Use seconds through the API to exercise the real server timer without
        # waiting for a minute boundary. The browser must switch to run two.
        import time

        due = datetime.now(timezone.utc) + timedelta(seconds=3)
        api(endpoint, dict(action="schedule", generation=1, version=api(endpoint)["routine"]["version"],
                           days=7, remaining=1, due=due.isoformat().replace("+00:00", "Z"), confirm=True))
        for _ in range(110):
            fresh = api(path)
            if fresh["project"]["phase"] == "review":
                break
            time.sleep(.5)
        assert fresh["project"]["generation"] == 2 and fresh["project"]["phase"] == "review"
        assert fresh["project"]["budget"]["used"] == 0 and not fresh["revisions"][0]["approved"]
        assert [j["mode"] for j in fresh["jobs"] if j["generation"] == 2] == ["inspect"]
        assert api(endpoint)["routine"]["state"] == "finished"
        expect(page.get_by_role("heading", name="Revision 2 is ready for review")).to_be_visible(timeout=12000)
        page.get_by_role("button", name="View plan", exact=True).press("Enter")
        expect(page.get_by_role("button", name="Review and start")).to_be_visible(timeout=12000)
        print(width, "live timer prepared a fresh proposal without starting an implementation")
