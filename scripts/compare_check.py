"""Exercise competing worktrees and review decisions against an offline process."""
import subprocess
import time

from playwright.sync_api import expect


def exercise_compare(browser, url, api, runner, worker, reviewer):
    second = api("employees", dict(name="Kai", title="Developer"))["id"]
    for width, case in [(375, "Tie"), (1360, "Neither"), (375, "One"), (1360, "One")]:
        page = browser.new_page(viewport={"width": width, "height": 812}, reduced_motion="reduce")
        page.set_default_timeout(15000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        title = f"{case} report {width}"
        page.goto(url + "/projects/new")
        page.get_by_label("Workflow").select_option("compare")
        page.get_by_label("Project name").fill(title)
        page.get_by_label("Objective").fill("Write a ready report to result.txt")
        page.get_by_label("First employee").select_option(worker)
        page.get_by_label("Second employee").select_option(second)
        page.get_by_label("Acceptance criteria").fill("The report starts with Ready")
        page.get_by_label("Verification executable").fill("node")
        page.get_by_label("Arguments").fill(
            "-e\nrequire('node:assert').equal(require('node:fs').readFileSync('result.txt','utf8').trim(), 'Ready by Kai')")
        assert page.get_by_label("Attempt limit").input_value() == "4"
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        with page.expect_response(lambda r: r.url.endswith("/projects") and r.request.method == "POST") as response:
            page.get_by_role("button", name="Prepare comparison").click()
        assert response.value.ok, response.value.text()
        path = "projects/" + response.value.json()["id"]
        page.get_by_role("button", name="View plan").click()
        page.get_by_role("button", name="Review and start").click()
        dialog = page.locator("dialog[open]")
        start = dialog.get_by_role("button", name="Approve revision 1 and start")
        expect(start).to_be_disabled()
        dialog.get_by_label("Reviewer").select_option(reviewer)
        dialog.get_by_label("Review computer").select_option(index=1)
        expect(start).to_be_enabled()
        start.click()
        for _ in range(320):
            view = api(path)
            if case == "One" and view["project"]["phase"] == "delivered":
                break
            if case != "One" and len([job for job in view["jobs"] if job["mode"] == "review" and job["status"] == "done"]) == 2:
                break
            time.sleep(.25)
        else:
            raise TimeoutError([(j["mode"], j["status"], j["error"]) for j in view["jobs"]])
        assert view["project"]["budget"]["used"] == 4
        results = page.get_by_role("region", name="Compare solutions")
        expect(results).to_be_visible()
        heading = {"Tie": "Both options passed", "Neither": "Neither option passed", "One": "One option passed"}
        expect(results.get_by_role("heading", name=heading[case])).to_be_visible()
        expect(results).to_contain_text("Ava")
        expect(results).to_contain_text("Sam")
        expect(results).to_contain_text("Kai")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        delivery = [j for j in view["jobs"] if j["mode"] == "deliver"]
        if case == "One":
            assert len(delivery) == 1
            repo = view["project"]["packagePath"] + "/repository"
            commit = view["project"]["delivery"]["sha"]
            content = subprocess.check_output(["git", "-C", repo, "show", commit + ":result.txt"], text=True)
            assert content.strip() == "Ready by Kai"
        else:
            assert not delivery and view["project"]["phase"] == "blocked"
            assert all(j["status"] == "done" for j in view["jobs"])
            expect(page.get_by_role("button", name="Retry job")).to_have_count(0)
            page.get_by_role("button", name="Office", exact=True).click()
            page.get_by_role("button", name="View comparison").click()
            expect(results).to_be_visible()
            page.get_by_role("button", name="Request revision", exact=True).click()
            expect(page.get_by_label("Workflow")).to_have_value("compare")
            expect(page.get_by_label("First employee")).to_have_value(worker)
            expect(page.get_by_label("Second employee")).to_have_value(second)
        page.get_by_role("button", name="Activity", exact=True).press("Enter")
        report = page.get_by_role("region", name="Run outcomes")
        assert report.locator("h2").evaluate("h => h.clientHeight < 40")
        expect(report.locator("dd")).to_have_text(["2 / 2", {"Tie": "2", "Neither": "0", "One": "1"}[case],
            {"Tie": "100%", "Neither": "0%", "One": "50%"}[case], "0%"])
        if case == "One":
            expect(report).to_contain_text(commit)
        else:
            expect(report).to_contain_text("No verified delivery")
        report.locator("summary").first.press("Enter")
        expect(report.locator("article")).to_have_count(2)
        for task in report.locator("article").all():
            task.locator("summary").press("Enter")
            expect(task.locator("li")).to_contain_text("The report starts with Ready")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        print(width, title, "checked four independent attempts, rubric and delivery status")
        assert not errors, errors
        page.close()
