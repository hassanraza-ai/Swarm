"""Time actual owner posts across two isolated Chromium sessions on loopback."""
import time

from playwright.sync_api import expect


def exercise_activity(browser, url, api, runner, worker):
    setup = dict(name="Dispatch", repository="local", branch="main", objective="Watch for updates",
                 constraints="", lead=dict(runnerId=runner, adapter="reference"), runnerIds=[runner],
                 publisherId=runner, limits=dict(attempts=2, minutes=5),
                 direct=dict(employeeId=worker, acceptance=["Posted"],
                             check=dict(executable="node", args=["--version"])))
    room = "projects/" + api("projects", setup)["id"]
    writer, reader = [browser.new_page(viewport={"width": width, "height": 812}, reduced_motion="reduce")
                      for width in (1360, 375)]
    errors = []
    markers = []
    reader.on("response", lambda r: markers.append(r.status) if r.url.endswith("/workspace/activity") else None)
    for page in (writer, reader):
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(url + "/" + room)
        page.get_by_role("button", name="Town Hall", exact=True).click()
        expect(page.get_by_label("Message to Town Hall")).to_be_visible()

    composer = writer.get_by_label("Message to Town Hall")
    draft = reader.get_by_label("Message to Town Hall")
    draft.fill("Unsent on this client")

    def post(text):
        composer.fill(text)
        start = time.monotonic()
        composer.press("Control+Enter")
        reader.wait_for_function("""text => Array.from(document.querySelectorAll('.hall-text'))
            .some(post => post.textContent === text)""", arg=text, timeout=8000)
        expect(reader.get_by_text(text, exact=True)).to_have_count(1)
        return time.monotonic() - start

    samples = [post(f"Dispatch {i}") for i in range(20)]
    p95 = sorted(samples)[18]
    print(f"20 posts across two Chromium sessions, submit to render p95 {p95:.3f}s, max {max(samples):.3f}s")
    assert 200 in markers and p95 < 2, (markers, samples)

    # Even if the fast path fails, normal reads still update the room.
    route = "**/api/v1/workspace/activity"
    reader.route(route, lambda request: request.fulfill(status=503, json={"error": "temporary"}))
    reader.wait_for_event("response", predicate=lambda r: r.status == 503 and r.url.endswith("/workspace/activity"))
    post("Fallback delivery")
    reader.unroute(route)
    reader.context.set_offline(True)
    expect(reader.get_by_text("Workspace updates paused.", exact=False)).to_be_visible()
    api(room + "/town-hall", dict(text="Posted while offline"))
    reader.context.set_offline(False)
    expect(reader.get_by_text("Posted while offline", exact=True)).to_be_visible(timeout=8000)
    expect(draft).to_have_value("Unsent on this client")
    reader.goto(url + "/board")
    card = reader.get_by_label("Company tasks").locator(".card-state")
    expect(card).to_have_text("proposed")
    start = time.monotonic()
    api(room + "/cancel", {})
    reader.wait_for_selector(".board .card-state.cancelled", timeout=5000)
    delay = time.monotonic() - start
    print(f"Owner cancellation reached the other board in {delay:.3f}s")
    assert delay < 2 and api(room)["project"]["phase"] == "cancelled"
    assert not errors, errors
    print("Fallback, offline recovery, unique posts and unsent draft passed")

    # Exercise both widths against a long, real discussion. Make the current
    # position explicit before injecting arrivals from another owner client.
    reader.goto(url + "/" + room)
    for page in (reader, writer):
        hall = page.get_by_role("button", name="Town Hall", exact=True)
        hall.click()
        feed = page.locator(".hall-feed")
        expect(feed).to_be_visible()
        catch_up = page.get_by_role("button", name="Catch up", exact=True)
        if catch_up.is_visible():
            catch_up.click()
        feed.press("Home")
        page.wait_for_function("() => document.querySelector('.hall-feed').scrollTop === 0")
        page.get_by_label("Message to Town Hall").fill("Keep this draft")
        api(room + "/town-hall", dict(text="While reading " + str(page.viewport_size["width"])))
        expect(page.locator(".hall-unread")).to_contain_text("1 unread post")
        assert feed.evaluate("node => node.scrollTop") == 0
        page.get_by_role("button", name="Activity", exact=True).press("Enter")
        expect(hall.locator(".hall-badge")).to_have_text("1")
        api(room + "/town-hall", dict(text="While away"))
        expect(hall.locator(".hall-badge")).to_have_text("2")
        hall.press("Enter")
        expect(page.get_by_label("Message to Town Hall")).to_have_value("Keep this draft")
        expect(page.locator(".hall-unread")).to_contain_text("2 unread posts")
        assert feed.evaluate("node => node.scrollTop") == 0
        assert "Keep this draft" not in page.evaluate("sessionStorage.getItem('swarm-rooms-v1')")
        page.reload()
        expect(page.locator(".hall-unread")).to_contain_text("2 unread posts")
        expect(page.get_by_label("Message to Town Hall")).to_have_value("")
        expect(page.locator(".hall-message[data-unread]")).to_contain_text("While reading")
        assert feed.evaluate("node => node.scrollHeight - node.scrollTop - node.clientHeight < 5")
        catch_up.press("Enter")
        expect(feed).to_be_focused()
        expect(page.locator(".hall-unread")).to_have_count(0)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        print(page.viewport_size["width"], "preserved reader position, restored unread boundary and cleared via keyboard")
    assert not errors, errors

    if reader.locator(".hall-unread").is_visible():
        reader.get_by_role("button", name="Catch up", exact=True).click()
    other = "projects/" + api("projects", {**setup, "name": "New room"})["id"]
    tabs = reader.get_by_role("navigation", name="Project tabs")
    draft.fill("First room only")
    tabs.get_by_role("button", name="New room", exact=True).click()
    expect(reader.get_by_role("heading", level=1, name="New room")).to_be_visible()
    reader.get_by_role("button", name="Town Hall", exact=True).click()
    expect(draft).to_have_value("")
    api(room + "/town-hall", dict(text="Catch up after switching rooms"))
    api(other + "/town-hall", dict(text="Second room only"))
    expect(reader.get_by_text("Second room only", exact=True)).to_be_visible()
    expect(reader.get_by_text("Catch up after switching rooms", exact=True)).to_have_count(0)
    tabs.get_by_role("button", name="Dispatch", exact=True).click()
    expect(draft).to_have_value("First room only")
    expect(reader.get_by_text("Second room only", exact=True)).to_have_count(0)
    expect(reader.locator(".hall-unread")).to_contain_text("1 unread post")
    expect(reader.locator(".hall-message[data-unread]")).to_contain_text("Catch up after switching rooms")
    assert not errors, errors
    print("Independent room cursors and drafts passed")
