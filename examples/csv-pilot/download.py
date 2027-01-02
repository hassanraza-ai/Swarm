"""Exercise a delivered pilot page locally. Only use a trusted copy of the pilot."""
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

page_path = Path(sys.argv[1]).resolve(strict=True)
expected = (
    '"Project","Lead","Tasks"\r\n'
    '"Search, v2","Ana ""AJ""","3"\r\n'
    '"UI\nrefresh","Chloé","0"\r\n'
    '"\'=1+2","","1"\r\n'
).encode()

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM"))
    for width in (375, 1360):
        page = browser.new_page(viewport={"width": width, "height": 800}, offline=True)
        # Provide only the delivered page and its script to a disconnected browser.
        page.route("http://pilot.test/index.html", lambda route: route.fulfill(
            content_type="text/html", body=page_path.read_bytes()))
        page.route("http://pilot.test/export.js", lambda route: route.fulfill(
            content_type="text/javascript", body=page_path.with_name("export.js").read_bytes()))
        page.goto("http://pilot.test/index.html")
        assert page.evaluate("document.documentElement.scrollWidth") <= width
        assert page.locator("td:visible").count() == 9
        button = page.get_by_role("button", name="Export CSV")
        button.focus()
        with page.expect_download(timeout=5000) as download:
            button.press("Enter")
        assert download.value.suggested_filename == "reports.csv"
        assert download.value.path().read_bytes() == expected
        page.close()
        print(f"CSV download passed at {width}px")
    browser.close()
