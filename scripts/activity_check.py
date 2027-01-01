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
