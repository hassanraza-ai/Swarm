"""Run inside direct-smoke.py --teams with a disposable local directory."""
import re

from playwright.sync_api import expect


def hire_team(page, url, api, width):
    before = api("employees")
    projects = api("projects")
    page.goto(url + "/employees")
    launch = page.get_by_role("button", name="Build a team")
    dialog = page.get_by_role("dialog")
    launch.press("Enter")
    expect(dialog.get_by_role("heading", name="Choose a team")).to_be_visible()
    page.keyboard.press("Escape")
    expect(launch).to_be_focused()
    launch.click()
    dialog.get_by_role("button", name=re.compile("Startup")).click()
    rows = dialog.get_by_role("group")
    expect(rows).to_have_count(4)
    name = rows.first.get_by_role("textbox", name="Name", exact=True)
    lead = f"Lead {width}"
    name.fill(lead)
    manager = rows.first.get_by_role("combobox", name="Reports to")
    manager.select_option("1")
    review = dialog.get_by_role("button", name="Review team")
    expect(review).to_be_disabled()
    expect(dialog.get_by_role("alert")).to_contain_text("reporting lines")
    manager.select_option("")
    rows.nth(1).get_by_role("combobox", name="Reports to").select_option("2")
    review.click()
    assert dialog.evaluate("d => d.scrollWidth <= d.clientWidth + 1")
    edit = dialog.get_by_role("button", name="Edit team")
    edit.click()
    expect(name).to_have_value(lead)
    review.click()
    assert api("employees") == before
    save = dialog.get_by_role("button", name="Hire 4 employees and save team")
    save.click()
    if width == 1360:
        expect(dialog.get_by_role("alert")).to_contain_text("already a saved team")
        assert api("employees") == before
        edit.click()
        dialog.get_by_label("Saved team name").fill("Startup two")
        review.click()
        save.click()
    expect(dialog).not_to_be_visible()
    expect(page.get_by_text("Hired 4 employees", exact=False)).to_be_visible()
    page.reload()
    expect(page.get_by_text(lead, exact=True)).to_be_visible()
    directory = {p["id"]: p for p in api("employees")}
    assert len(directory) == len(before) + 4
    team = next(t for t in api("team-templates") if directory[t["members"][0]]["name"] == lead)
    manager, engineer, designer = team["members"]
    assert directory[engineer]["managerId"] == designer and directory[designer]["managerId"] == manager
    assert directory[team["reviewerId"]]["title"] == "Quality reviewer"
    assert api("projects") == projects
    print(width, "verified hiring, reporting links and persistence")
    return team


def preview_subset(page, api, path, team):
    first, second, third = team["members"]
    page.get_by_label("Workspace teams").select_option(team["id"])
    a, b = [page.get_by_label("Assign Writer " + i) for i in ("1", "2")]
    a.select_option("-")
    b.select_option("-")
    preview = page.get_by_role("button", name="Check and fill assignments")
    expect(preview).to_be_disabled()
    a.select_option(first)
    confirm = page.get_by_role("checkbox", name=re.compile("Leave these employees out"))
    confirm.check()
    b.select_option(second)
    expect(confirm).not_to_be_checked()
    expect(preview).to_be_disabled()
    omitted = next(p["name"] for p in api("employees") if p["id"] == third)
    expect(confirm).to_have_accessible_name(re.compile(re.escape(omitted)))
    confirm.check()
    with page.expect_response(lambda r: r.url.endswith("/team-preview")) as response:
        preview.click()
    assert response.value.ok, response.value.text()
    assert response.value.request.post_data_json["unassigned"] == [third]
    expect(page.get_by_label("Employee for Writer 1")).to_have_value(first)
    expect(page.get_by_label("Employee for Writer 2")).to_have_value(second)
    page.get_by_role("button", name="Review and start").click()
    expect(page.locator("dialog[open]").get_by_label("Reviewer")).to_have_value(team["reviewerId"])
    assert api(path)["project"]["phase"] == "review" and not api(path)["assignments"]
    assert team in api("team-templates")
    page.reload()
    expect(page.get_by_label("Employee for Writer 1")).to_have_value("")
    page.get_by_text("Saved teams", exact=True).click()
    print("Confirmed a smaller team without changing the roster or approving the plan")
