"""Exercise retirement and recovery on a real loopback coordinator."""

from playwright.sync_api import expect


def exercise_retirement(browser, url, api, worker):
    path = "employees/" + worker
    for width in (375, 1360):
        page = browser.new_page(viewport={"width": width, "height": 812}, reduced_motion="reduce")
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.set_default_timeout(12000)
        page.goto(url + "/employees")
        row = page.get_by_role("button", name="Sam Developer")
        row.click()
        button = lambda label: page.get_by_role("button", name=label, exact=True)
        button("Retire employee").click()
        preview = page.get_by_role("dialog", name="Retire employee?")
        expect(preview).to_contain_text("No outstanding responsibilities")
        # A different owner adds a report after the initial preview.
        team = api("team-templates", dict(name="Reference team", members=[worker], reviewerId=None))
        report = api("employees", dict(name="Jo " + str(width), title="Analyst", managerId=worker))
        button("Confirm retirement").click()
        expect(preview).to_contain_text("responsibilities changed")
        expect(button("Confirm retirement")).to_be_disabled()
        button("Refresh preview").click()
        expect(preview).to_contain_text("Direct report · " + report["name"])
        expect(button("Confirm retirement")).to_be_disabled()
        assert preview.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        expect(preview).to_contain_text("Saved team · Reference team")
        page.once("dialog", lambda prompt: prompt.dismiss())
        button("Remove saved team").click()
        assert team in api("team-templates")
        page.once("dialog", lambda prompt: prompt.accept())
        button("Remove saved team").click()
        expect(button("Remove saved team")).to_have_count(0)
        expect(preview).to_contain_text("Direct report · " + report["name"])
        assert team not in api("team-templates")
        api("employees/" + report["id"] + "/manage", dict(type="report", managerId=None))
        button("Refresh preview").click()
        expect(button("Confirm retirement")).to_be_enabled()
        page.keyboard.press("Escape")
        assert not api(path + "/retirement")["retired"]
        button("Retire employee").click()
        button("Confirm retirement").click()
        expect(row).to_contain_text("Retired")
        page.reload()
        row.click()
        expect(button("Resume assignments")).to_have_count(0)
        expect(page.get_by_label("Manager for Sam")).to_have_count(0)
        assert not page.locator('select[name="manager"] option[value="' + worker + '"]').count()
        button("Restore employee").click()
        restore = page.get_by_role("dialog", name="Restore employee?")
        expect(restore).to_contain_text("assignments paused")
        button("Confirm restoration").click()
        expect(row).to_contain_text("Paused")
        button("Resume assignments").click()
        button("Confirm resume").click()
        expect(button("Pause assignments")).to_be_visible()
        assert not api(path + "/impact")["paused"]
        assert not api(path + "/retirement")["retired"]
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        assert not errors, errors
        page.close()
        print(width, "stale retirement, direct report, cancel, retire, reload, restore and resume passed")
