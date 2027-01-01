"""Exercise the production UI with an isolated, simulated API and Chromium.

Run npm run build, install Python Playwright and its Chromium browser, then
python scripts/office-smoke.py. Set CHROMIUM to use an existing executable.
No workspace, provider, network service or physical GPU is required.
"""

from datetime import datetime, timezone
import os
from pathlib import Path
import re
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


WEB = Path(__file__).resolve().parents[1] / 'dist' / 'web'


def check(browser, width):
    now = datetime.now(timezone.utc).isoformat()
    agent = dict(runnerId='pc', adapter='reference')
    setup = dict(name='Reports', repository='local', branch='main', lead=agent, objective='Check export', constraints='',
                 runnerIds=['pc'], publisherId='pc')
    project = dict(id='demo', name='Reports', repository='local', updatedAt=now,
                   phase='blocked', generation=1, decisions=[], setup=setup)
    roles = [dict(id=role, title=role.title(), agent=agent, team='reports')
             for role in ('writer', 'editor', 'engineer')]
    task = dict(id='csv', title='Check columns', instructions='Check export',
                acceptance=['All columns present'], dependsOn=[], role='engineer')
    plan = dict(summary='Reports', teams=[], roles=roles, tasks=[task], checks=[])
    job = dict(id='job', taskId='csv', mode='implement', status='failed', label='Check',
               error='Missing column', generation=1, attempt=2, **agent)
    view = dict(project=project, jobs=[job], events=[], discussion=[],
                revisions=[dict(id='plan', generation=1, number=1, approved=True, createdAt=now, plan=plan)])
    api = {'workspace': dict(local=False, signIn=True), 'employees': [], 'projects': [project],
           'projects/demo': view, 'runners': [dict(id='pc', name='PC', adapters=[], slots=1,
                                                  lastSeen=now, revoked=False)]}
    api['board'] = [dict(projectId='demo', key='plan/csv', state='failed', desk='engineer', runnerId='pc',
                         role='Engineer', title='Check columns', impact=0)]
    writes, scenes, errors = [], [], []

    def respond(route):
        req = route.request
        path = urlparse(req.url).path
        if path.startswith('/api/v1/'):
            if req.method == 'POST':
                writes.append((path, req.post_data_json))
                job.update(status='queued', error=None)
                project.update(phase='executing')
                return route.fulfill(json={})
            return route.fulfill(json=api[path.removeprefix('/api/v1/')])
        if path.startswith(('/assets/scene-', '/assets/floor-scene-', '/assets/react-three-fiber.')):
            scenes.append(path)
        asset = WEB / ('index.html' if path in ('/', '/projects/demo') else path.lstrip('/'))
        if asset.resolve().is_relative_to(WEB) and asset.is_file():
            return route.fulfill(path=asset)
        route.abort()

    page = browser.new_page(service_workers='block', viewport={'width': width, 'height': 850}, reduced_motion='reduce')
    page.set_default_timeout(8000)
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route('**/*', respond)
    page.add_init_script("""Object.defineProperties(navigator, {
        connection: {value: {saveData: true}}, hardwareConcurrency: {value: 8}, deviceMemory: {value: 8}
    })""")
    page.goto('https://office.test/')

    def press(name):
        page.get_by_role('button', name=name, exact=True).press('Enter')

    lobby = page.get_by_role('navigation', name='Select a room')
    expect(lobby.get_by_role('button', name=re.compile('Reports'))).to_have_attribute('aria-pressed', 'true')
    press('View decisions (1)')
    expect(page.locator('#attention')).to_be_focused()
    page.get_by_role('region', name='Selected room').get_by_role('button', name=re.compile('Check columns')).press('Enter')
    expect(page.get_by_role('dialog', name='Check columns')).to_be_visible()
    assert page.url.endswith('/projects/demo#task/plan/csv')
    page.go_back()
    expect(lobby).to_be_visible()
    assert not scenes
    if width != 375:
        press('3D floor')
        expect(page.locator('.lobby-map.mapped')).to_be_visible(timeout=15000)
        assert any('floor-scene-' in path for path in scenes)
        page.locator('canvas').evaluate("""canvas =>
          canvas.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()""")
        expect(page.locator('canvas')).to_have_count(0)
        expect(lobby).to_be_visible()
        expect(page.get_by_text('3D is unavailable.', exact=False)).to_be_visible()
        press('Auto')
        scenes.clear()
    press('Open office →')
    expect(page.get_by_text('Saving data and graphics resources')).to_be_visible()
    camera = page.get_by_role('group', name='Office camera')
    expect(camera).to_have_count(0)
    assert not scenes
    desk = page.get_by_role('button', name=re.compile('Desk 4 .*Engineer'))
    desk.press('Enter')
    press('2D desks')
    page.reload()
    expect(desk).to_have_attribute('aria-pressed', 'true')
    expect(page.get_by_role('button', name='2D desks')).to_have_attribute('aria-pressed', 'true')
    assert not scenes
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')

    if width != 375:
        press('3D room')
        expect(camera).to_be_visible(timeout=15000)
        assert scenes

    def sync():
        page.evaluate("window.dispatchEvent(new Event('online'))")

    # Model the outstanding lease, a selective exception, loss of contact,
    # and requeue. The visible controls must never mutate these fixtures.
    original = job.copy()
    job.update(status='running', error=None)
    project.update(phase='executing')
    control = dict(version=1, paused=True, active=1, queued=0, publishing=0)
    api['workspace']['control'] = control
    sync()
    expect(desk).to_contain_text('Stop requested')
    expect(page.get_by_label('Personal board')).to_contain_text('Last attempt 2')
    page.get_by_role('button', name=re.compile('^Team wall')).first.press('Enter')
    panel = page.get_by_role('dialog', name='Team wall')
    expect(panel.get_by_role('button', name='Active 0')).to_be_visible()
    expect(panel.get_by_role('button', name='Pending 1')).to_be_visible()
    expect(panel).to_contain_text('Stop requested')
    page.keyboard.press('Escape')
    control.update(version=2, keep=dict(id='demo', generation=1, name='Reports'))
    api['runners'][0].update(lastSeen=datetime.now(timezone.utc).isoformat())
    sync()
    expect(desk).to_contain_text('Working')
    # A computer pause also stops the run kept active by the company.
    api['runners'][0].update(control=dict(version=1, paused=True))
    sync()
    expect(desk).to_contain_text('Stop requested')
    job.update(status='queued')
    sync()
    expect(desk).to_contain_text('Computer paused')
    expect(page.get_by_label('Personal board')).to_contain_text('Computer paused')
    api['runners'][0].update(control=dict(version=2, paused=False))
    job.update(status='running')
    sync()
    expect(desk).to_contain_text('Working')
    api['runners'][0].update(revoked=True)
    sync()
    expect(desk).to_contain_text('Offline')
    expect(page.get_by_label('Personal board')).to_contain_text('Lost contact')
    api['runners'][0].update(revoked=False)
    job.update(status='queued')
    control.pop('keep')
    control.update(version=3, active=0, queued=1)
    sync()
    expect(desk).to_contain_text('Room paused')
    job.update(original)
    project.update(phase='blocked')
    del api['workspace']['control']
    sync()
    expect(desk).to_contain_text('Blocked')
    assert not writes

    if width == 375:
        press('Team board →')
        page.get_by_role('link', name='Check columns', exact=True).first.press('Enter')
    else:
        screen = page.locator('.wall-screen')
        expect(screen).to_be_in_viewport()
        bounds = screen.bounding_box()
        page.mouse.click(bounds['x'] + bounds['width']/2, bounds['y'] + bounds['height']/2)
        wall = page.get_by_role('dialog', name='Team wall')
        wall.get_by_role('link', name='Check columns').press('Enter')

    dialog = page.get_by_role('dialog', name='Check columns')
    expect(dialog).to_be_visible()
    assert page.url.endswith('#task/plan/csv')
    if width != 375:
        page.locator('canvas').evaluate("""canvas =>
          canvas.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()""")
        expect(page.locator('canvas')).to_have_count(0)
        expect(dialog).to_be_visible()
        press('Open desk')
        expect(desk).to_have_attribute('aria-pressed', 'true')
        expect(camera).to_have_count(0)
        expect(page.get_by_text('3D is unavailable.', exact=False)).to_be_visible()
        press('3D room')
        expect(camera).to_be_visible(timeout=15000)
        expect(desk).to_have_attribute('aria-pressed', 'true')
        personal = page.get_by_label('Personal board')
        personal.locator('summary').press('Enter')
        personal.get_by_role('link', name='Open task details').press('Enter')

    press('Retry assignment')
    expect(page.get_by_text('In progress', exact=True).first).to_be_visible()
    assert writes == [('/api/v1/projects/demo/retry', {'jobId': 'job', 'attempt': 2})], writes
    assert not errors, errors
    page.close()
    print(f'{width}px passed, simulated retry {writes[0]}')


if __name__ == '__main__':
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.getenv('CHROMIUM'),
            args=['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'])
        try:
            for size in (375, 1366):
                check(chromium, size)
        finally:
            chromium.close()
