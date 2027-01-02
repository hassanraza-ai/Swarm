"""Check the PR review flow on loopback with simulated GitHub metadata."""
from copy import deepcopy

from playwright.sync_api import expect


def exercise_delivery(browser, url, width, proposal, delivered):
    repo = "https://github.com/fixture/reports"
    path = "/projects/" + delivered["project"]["id"]
    review = deepcopy(proposal)
    result = deepcopy(delivered)
    for view in (review, result):
        view["project"]["setup"]["repository"] = repo + ".git"
    receipt = result["project"]["delivery"]
    receipt["url"] = repo + "/pull/17"
    page = browser.new_page(viewport=dict(width=width, height=812), reduced_motion="reduce")
    page.set_default_timeout(10000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("https://github.com/**", lambda route: route.abort())
    current = review
    page.route("**/api/v1" + path, lambda route: route.fulfill(json=current))

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    try:
        page.goto(url + path)
        button("Plan").press("Enter")
        button("Review and start").press("Enter")
        expect(page.locator("dialog[open]")).to_contain_text("one draft pull request")
        page.keyboard.press("Escape")
        current = result
        page.reload()
        panel = page.locator(".decision.delivery")
        for section in ("Overview", "Tasks"):
            button(section).press("Enter")
            expect(panel).to_be_visible()
            diff = panel.get_by_role("link", name="View verified diff")
            expect(diff).to_have_attribute("href", repo + "/compare/" + receipt["base"] + "..." + receipt["sha"])
            expect(panel.get_by_role("link", name="Review pull request")).to_have_attribute("href", receipt["url"])
            expect(panel.get_by_role("button", name="Apply to local branch")).to_have_count(0)
            summary = panel.get_by_text("Full commit IDs", exact=True)
            summary.press("Enter")
            expect(panel.locator("details")).to_contain_text(receipt["base"])
            expect(panel.locator("details")).to_contain_text(receipt["sha"])
            assert panel.evaluate("node => node.scrollWidth <= node.clientWidth + 1")
            summary.press("Enter")
        receipt["url"] = "https://github.com/other/reports/pull/17"
        page.reload()
        button("Overview").press("Enter")
        expect(panel.get_by_role("alert")).to_contain_text("Could not verify")
        expect(panel.get_by_role("link")).to_have_count(0)
        assert not errors, errors
        print(width, "draft approval, pinned diff and foreign PR rejection passed with simulated GitHub data")
    finally:
        page.close()
