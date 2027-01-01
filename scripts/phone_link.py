"""Exercise app routing with a simulated Capacitor bridge and a local project."""
from pathlib import Path
import re
import json
from playwright.sync_api import expect


def exercise_link(browser, url, api, view):
    project = view["project"]
    key = view["revisions"][0]["id"] + "/direct"
    link = "swarmhq://task/" + project["id"] + "/" + key
    for platform in ("android", "ios"):
        page = browser.new_page(viewport={"width": 375, "height": 812}, reduced_motion="reduce")
        page.set_default_timeout(12_000)
        errors = []
        writes = []
        state = "live"
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.add_init_script("""
          window.CapacitorCustomPlatform = { name: PLATFORM };
          window.permission = 'denied';
          window.reminders = [];
          window.cleanup = [];
          window.Capacitor = {
            PluginHeaders: [
              {name:"App", methods:[{name:"getLaunchUrl",rtype:"promise"},{name:"addListener"}]},
              {name:"SecureStorage",methods:["internalGetItem","internalRemoveItem"].map(name=>({name,rtype:"promise"}))},
              {name:"LocalNotifications",methods:[{name:"addListener"},
                ...["checkPermissions","requestPermissions","schedule","cancel","getPending","removeDeliveredNotificationsById"]
                .map(name=>({name,rtype:"promise"}))]}
            ],
            nativePromise: async (plugin, method, args) => {
              if (method === "internalRemoveItem") {
                sessionStorage.removeItem('paired');
                return {success:true};
              }
              if (method === "checkPermissions") return {display:window.permission};
              if (method === "getPending") return {notifications:window.reminders};
              if (method === "schedule") {
                window.reminders.push(...args.notifications);
                return args;
              }
              if (method === "cancel") { window.reminders = []; window.cleanup.push(method); return; }
              if (method === "removeDeliveredNotificationsById") { window.cleanup.push(method); return; }
              if (method === "getLaunchUrl") return {url: LINK};
              if (method === "internalGetItem") return {data: sessionStorage.getItem('paired')};
              throw Error(method);
            },
            nativeCallback: (plugin, method, args, callback) => {
              if (args.eventName === 'appUrlOpen') window.receiveTask = callback;
              if (args.eventName === 'localNotificationActionPerformed') window.inboxTap = callback;
              return '1';
            }
          };
        """.replace("PLATFORM", json.dumps(platform)).replace("LINK", json.dumps(link)))

        def read(route):
            request = route.request
            headers = {"access-control-allow-origin": "*", "access-control-allow-headers": "authorization"}
            if request.method == "OPTIONS":
                return route.fulfill(status=204, headers=headers)
            if request.method != "GET":
                writes.append(request.method)
                return route.abort()
            resource = request.url.split("/phone/")[1]
            if resource == "workspace" and state != "live":
                return route.fulfill(status=401 if state == "revoked" else 503, json={"error":state}, headers=headers)
            route.fulfill(json=api(resource), headers=headers)

        # The installed app bundles its own HTML with an HTTPS API policy.
        # Keep the loopback server's separate browser-only policy intact.
        mobile = Path(__file__).with_name("mobile.mjs").read_text()
        policy = re.search(r'const csp = "([^"]+)"', mobile)[1]
        def app_shell(route):
            response = route.fetch()
            route.fulfill(response=response, headers={**response.headers, "content-security-policy": policy})
        page.route(url + "/", app_shell)
        page.route("https://fixture.invalid/api/v1/phone/**", read)
        page.goto(url)
        expect(page.get_by_role("heading", name="Connect your phone")).to_be_visible()
        expect(page.get_by_role("status")).to_contain_text("Task link received")
        page.evaluate("""sessionStorage.setItem('paired', JSON.stringify({
            origin:'https://fixture.invalid',credential:'x'.repeat(43)
        }))""")
        page.reload()
        notice = page.get_by_role("region", name="Incoming task")
        expect(notice).to_contain_text(project["name"], timeout=12000)
        assert "/projects/" not in page.url
        alarm = page.get_by_role("region", name="Inbox reminder")
        schedule = alarm.get_by_role("button", name="Remind me in 15 minutes")
        schedule.click()
        expect(alarm).to_contain_text("Enable notifications")
        assert page.evaluate("window.reminders") == []
        page.evaluate("window.permission = 'granted'")
        schedule.click()
        cancel = alarm.get_by_role("button", name="Cancel reminder")
        cancel.click()
        expect(alarm).to_contain_text("Reminder cancelled")
        schedule.click()
        expect(cancel).to_be_visible()
        reminder, = page.evaluate("window.reminders")
        assert sorted(reminder) == ["body", "id", "isExactNotification", "schedule", "title"]
        assert reminder["body"] == "Check your decisions inbox." and not reminder["isExactNotification"]
        notice.get_by_role("button", name="View linked task").click()
        expect(page.get_by_role("dialog", name=project["name"])).to_be_visible()
        page.get_by_role("button", name="Close", exact=True).click()
        page.evaluate("url => window.receiveTask({url})", link + "?approve=true")
        expect(notice).to_have_count(0)
        page.evaluate("url => window.receiveTask({url})", link + "-missing")
        notice.get_by_role("button", name="View linked task").click()
        expect(page.get_by_role("dialog", name="Task unavailable")).to_be_visible()
        page.get_by_role("button", name="Close", exact=True).click()
        page.evaluate("id => window.inboxTap({actionId:'dismiss',notification:{id}})", reminder["id"])
        assert "/projects/" in page.url
        state = "offline"
        page.evaluate("""id => {
            window.reminders = [];
            for (let i=0; i<2; i++) window.inboxTap({actionId:'tap',notification:{id}});
        }""", reminder["id"])
        expect(page.get_by_text("Workspace updates paused.", exact=False)).to_be_visible()
        assert "/projects/" in page.url
        state = "live"
        page.evaluate("window.dispatchEvent(new Event('online'))")
        expect(page.get_by_role("heading", name="Needs your attention")).to_be_focused()
        expect(schedule).to_be_visible()
        schedule.click()
        expect(cancel).to_be_visible()
        state = "revoked"
        page.evaluate("window.cleanup = []; window.dispatchEvent(new Event('online'))")
        expect(page.get_by_role("heading", name="Connect your phone")).to_be_visible()
        page.wait_for_function("window.cleanup.length >= 2 && !sessionStorage.getItem('paired')")
        assert page.evaluate("window.reminders") == []
        assert not errors and not writes, (errors, writes)
        print(platform, "simulated native bridge checked pairing, cold launch, confirmation, stale task, reminder, reconnect and revocation")
        page.close()
