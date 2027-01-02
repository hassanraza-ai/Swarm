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

    writer.get_by_role("button", name="Overview", exact=True).click()
    exercise_archive(reader, api, room, errors)
    exercise_archive(writer, api, room, errors)
    for page in (writer, reader):
        exercise_retry(page, api, room)
    assert not errors, errors


def exercise_retry(page, api, room):
    width = page.viewport_size["width"]
    path = "**/api/v1/" + room + "/town-hall"
    draft = page.get_by_label("Message to Town Hall")
    submit = page.get_by_role("button", name="Send", exact=True)
    marker = f"Review column names at {width}"
    hall = page.get_by_role("button", name="Town Hall", exact=True)
    overview = page.get_by_role("button", name="Overview", exact=True)

    def matches():
        return [post for post in api(room)["discussion"] if post["text"] == marker]

    def lose_response(route):
        assert route.fetch().ok
        route.abort("failed")

    page.locator(".hall-reply").last.press("Enter")
    draft.fill(marker)
    page.route(path, lose_response, times=1)
    submit.press("Enter")
    expect(page.locator(".hall-error")).to_be_visible()
    expect(draft).to_have_value(marker)
    first, = matches()
    assert first["replyTo"]
    overview.press("Enter")
    hall.press("Enter")
    expect(page.locator(".hall-composer")).to_contain_text("Send again to retry")
    assert "receipt" not in page.evaluate("sessionStorage.getItem('swarm-rooms-v1')")
    submit.press("Enter")
    expect(draft).to_have_value("")
    assert matches() == [first]

    # Hold the acknowledgement of an intentional repeat while the owner
    # switches sections and starts another draft in the same room.
    held = []

    def delay_response(route):
        response = route.fetch()
        assert response.ok
        held.append((route, response))

    page.route(path, delay_response, times=1)
    draft.fill(marker)
    submit.press("Enter")
    expect(page.get_by_role("button", name="Sending…")).to_be_visible()
    overview.press("Enter")
    hall.press("Enter")
    draft.fill("My newer draft")
    (route, response), = held
    with page.expect_response("**/api/v1/" + room):
        route.fulfill(response=response)
    expect(page.get_by_text(marker, exact=True)).to_have_count(2)
    overview.press("Enter")
    hall.press("Enter")
    expect(draft).to_have_value("My newer draft")
    assert len(matches()) == 2
    print(width, "dropped acknowledgement, reply retry, deliberate repeat and newer draft passed")


def exercise_archive(page, api, room, errors):
    width = page.viewport_size["width"]
    hall = page.get_by_role("button", name="Town Hall", exact=True)
    hall.press("Enter")
    draft = page.get_by_label("Message to Town Hall")
    draft.fill("Private unsent archive draft")
    page.get_by_role("button", name="Overview", exact=True).press("Enter")
    if width == 375:
        root = api(room + "/town-hall", dict(text="Archive entry 0"))["id"]
        reply = api(room + "/town-hall", dict(text="Archive entry 1", replyTo=root))["id"]
        for i in range(2, 152):
            api(room + "/town-hall", dict(text=f"Archive entry {i}"))
        api(room + "/town-hall", dict(text="Latest reply", replyTo=reply))
        expect(hall.locator(".hall-badge")).to_have_text("150+", timeout=10000)
    else:
        expect(page.locator(".hall-badge")).to_have_text("150+")
    hall.press("Enter")
    expect(page.locator(".hall-unread")).to_contain_text("At least 150 unread posts")
    boundary = page.locator(".hall-message[data-unread]").get_attribute("id")
    launch = page.get_by_role("button", name="History", exact=True)
    launch.press("Enter")
    archive = page.get_by_role("dialog", name="Town Hall history")
    items = archive.locator("article")
    expect(items).to_have_count(25)
    snapshot = items.all_text_contents()
    assert "Private unsent" not in str(snapshot)
    assert archive.evaluate("node => node.scrollWidth <= node.clientWidth + 1")
    original = archive.get_by_role("button", name="View original post")
    follow_original(page, original)
    expect(archive.get_by_label("Discussion page")).to_have_value("0")
    assert items.all_text_contents() == snapshot
    api(room + "/town-hall", dict(text=f"New arrival at {width}"))
    expect(page.locator(".hall-text").last).to_have_text(f"New arrival at {width}")
    history_path = "**/api/v1/" + room + "/town-hall/history?*"
    page.route(history_path, lambda route: route.fulfill(status=503, json={"error": "temporary"}), times=1)
    archive.get_by_role("button", name="Older", exact=True).press("Enter")
    expect(archive.get_by_role("alert")).to_contain_text("Could not load")
    expect(items).to_have_count(0)
    archive.get_by_role("button", name="Retry").press("Enter")
    expect(archive.get_by_role("status")).to_contain_text("Page 2")
    expect(items).to_have_count(25)
    assert not set(snapshot).intersection(items.all_text_contents())
    archive.get_by_role("button", name="Newer", exact=True).press("Enter")
    expect(archive.get_by_role("status")).to_contain_text("Page 1")
    assert items.all_text_contents() == snapshot
    archive.get_by_label("Discussion page").select_option(label="Page 6")
    expect(archive.get_by_role("status")).to_contain_text("Page 6")
    archive.get_by_role("button", name="Older", exact=True).press("Enter")
    expect(archive.get_by_role("status")).to_contain_text("Page 7")
    expect(archive).to_contain_text("Archive entry 0")
    page.keyboard.press("Escape")
    expect(launch).to_be_focused()
    expect(draft).to_have_value("Private unsent archive draft")
    expect(page.locator(".hall-unread")).to_contain_text("At least 150 unread posts")
    assert page.locator(".hall-message[data-unread]").get_attribute("id") != boundary
    live = page.locator(".hall-quote").get_by_role("button", name="View original post")
    expect(page.locator(".hall-messages")).not_to_contain_text("Archive entry 0")
    # A stale response for another position must never replace the requested post.
    page.route(history_path, lambda route: route.fulfill(json={"posts": [{"id": "different", "text": "Wrong position"}]}), times=1)
    live.press("Enter")
    context = page.get_by_role("dialog", name="Original post")
    expect(context.get_by_role("alert")).to_be_visible()
    expect(context).not_to_contain_text("Wrong position")
    page.keyboard.press("Escape")
    expect(live).to_be_focused()
    follow_original(page, live)
    expect(draft).to_have_value("Private unsent archive draft")
    assert not errors, errors
    print(width, "history beyond the live feed, moving window, keyboard, draft and unread state passed")

def follow_original(page, launch):
    launch.press("Enter")
    context = page.get_by_role("dialog", name="Original post")
    message = context.get_by_role("region", name="Original message")
    expect(message).to_contain_text("Archive entry 1")
    context.get_by_role("button", name="Earlier post").press("Enter")
    expect(message).to_contain_text("Archive entry 0")
    expect(context.get_by_role("button", name="Earlier post")).to_have_count(0)
    assert context.evaluate("node => node.scrollWidth <= node.clientWidth + 1")
    context.get_by_role("button", name="Back to reply").press("Enter")
    expect(message).to_contain_text("Archive entry 1")
    page.keyboard.press("Escape")
    expect(launch).to_be_focused()
