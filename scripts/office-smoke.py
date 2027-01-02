"""Exercise the production UI with an isolated, simulated API and Chromium.

Run npm run build, install Python Playwright and its Chromium browser, then
python scripts/office-smoke.py. Set CHROMIUM to use an existing executable.
Pass --team for 20 employees, the lead, turn latency and a five-second camera sample.
Pass --hardware to leave Chromium graphics selection alone. Check the printed
renderer before interpreting the sample. No provider or network is required.
"""

from datetime import datetime, timezone
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


WEB = Path(__file__).resolve().parents[1] / 'dist' / 'web'


def overview(page, press, width, errors, writes, api):
    press('Open office →')
    press('3D room')
    expect(page.get_by_role('group', name='Office camera')).to_be_visible(timeout=20000)
    stage = page.locator('.scene')
    zone_size = stage.locator('canvas').evaluate('el => [el.width, el.height]')
    press('All desks')
    labels = page.locator('.seat-label')
    expect(labels).to_have_count(21)
    expect(labels.last).to_contain_text('Zara')
    stage.scroll_into_view_if_needed()
    page.wait_for_function("""() => [...document.querySelectorAll('.seat-label')].length === 21 &&
        [...document.querySelectorAll('.seat-label')].every(el => el.style.transform)""")
    assert stage.evaluate("""scene => {
        const area = scene.getBoundingClientRect()
        const boxes = [...scene.querySelectorAll('.seat-label')].map(el => el.getBoundingClientRect())
        return boxes.every((box, i) => box.x >= area.x && box.right <= area.right &&
            box.y >= area.y && box.bottom <= area.bottom && !boxes.slice(0, i).some(other =>
            box.x < other.right && box.right > other.x && box.y < other.bottom && box.bottom > other.y))
    }""")
    if os.getenv('SWARM_OFFICE_SHOTS'):
        stage.screenshot(path=os.path.join(os.environ['SWARM_OFFICE_SHOTS'], f'room-{width}.png'))
    # Hit the last workstation just above its label. The shared desk picker
    # and board must both reflect that selection.
    box = labels.last.bounding_box()
    page.mouse.click(box['x'] + box['width']/2, box['y'] - stage.bounding_box()['width'] * .04)
    active = page.get_by_role('button', name=re.compile('Desk 21 .*Zara'))
    expect(active).to_have_attribute('aria-pressed', 'true')
    expect(page.get_by_label('Personal board')).to_contain_text('Zara')
    press('Focus desk')
    expect(labels).to_have_count(0)
    expect(page.get_by_role('heading', name='Zone 7 of 7')).to_be_visible()
    expect(page.get_by_role('region', name='Employee assignment')).to_contain_text('Reports to Adil')
    press('Pause assignments')
    queue = page.get_by_role('dialog', name='Pause assignments?')
    expect(queue).to_contain_text('Zara')
    expect(queue).to_contain_text('No running or queued assignments.')
    page.keyboard.press('Escape')
    expect(queue).not_to_be_visible()
    expect(page.locator("dialog.impact")).to_have_count(0)
    expect(labels).to_have_count(0)
    # A newer workspace poll must invalidate an open confirmation, even
    # if the next room read brings both snapshots back into agreement.
    press('Pause assignments')
    expect(queue).to_be_visible()
    pause = page.get_by_role('button', name='Pause assignments', exact=True)
    api['projects'] = [dict(api['projects/demo']['project'], generation=2)]
    page.evaluate("window.dispatchEvent(new Event('online'))")
    expect(queue).to_have_count(0)
    expect(pause).to_have_count(0)
    api['projects'] = [api['projects/demo']['project']]
    page.evaluate("window.dispatchEvent(new Event('online'))")
    expect(pause).to_be_visible()
    expect(queue).to_have_count(0)
    press('All desks')
    expect(labels).to_have_count(21)
    stage.scroll_into_view_if_needed()
    page.wait_for_function("() => document.querySelector('.seat-label').style.transform")
    # Use reduced motion as an exact reference for the final projection.
    page.emulate_media(reduced_motion='reduce')
    projection = """() => [...document.querySelectorAll('.seat-label')].map(
        el => el.style.transform + el.style.maxWidth).join('|')"""
    center = page.evaluate(projection)
    press('Rotate left')
    page.wait_for_function(f"center => ({projection})() !== center", arg=center)
    left = page.evaluate(projection)
    press('Rotate right')
    page.wait_for_function(f"center => ({projection})() === center", arg=center)
    if width == 1920:
        page.emulate_media(reduced_motion='no-preference')
        turn = page.evaluate("""async left => {
          const projection = """ + projection + """
          const canvas = document.querySelector('.scene canvas')
          const full = canvas.width
          let frames = 0, min = full
          const start = performance.now()
          document.querySelector('[aria-label="Rotate left"]').click()
          while (projection() !== left && performance.now() - start < 15000) {
            await new Promise(requestAnimationFrame)
            min = Math.min(min, canvas.width)
            frames++
          }
          return {ms: Math.round(performance.now()-start), frames, full, min,
                  settled: projection() === left && canvas.width === full}
        }""", left)
        print('Single turn to exact reduced-motion projection', turn)
        assert turn['settled']
        page.emulate_media(reduced_motion='reduce')
        press('Rotate right')
        page.wait_for_function(f"center => ({projection})() === center", arg=center)
        page.emulate_media(reduced_motion='no-preference')
        stats = page.evaluate("""async () => {
          const canvas = document.querySelector('.scene canvas')
          const gl = canvas.getContext('webgl2')
          const ext = gl.getExtension('WEBGL_debug_renderer_info')
          const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unreported'
          const draw = gl.drawElementsInstanced
          const full = [canvas.width, canvas.height]
          const css = [canvas.clientWidth, canvas.clientHeight]
          let draws = 0, frames = 0, last = 0, min = full, resized = false
          gl.drawElementsInstanced = function (...args) {
            if (args[4] > 300) {
              draws++
              if (canvas.width < min[0]) min = [canvas.width, canvas.height]
              if (canvas.clientWidth !== css[0] || canvas.clientHeight !== css[1]) resized = true
            }
            return draw.apply(this, args)
          }
          const started = performance.now()
          let next = 0, direction = 0
          const buttons = ['left','right','right','left']
          while (performance.now() - started < 5000) {
            if (performance.now() - started >= next) {
              document.querySelector('[aria-label="Rotate ' + buttons[direction++ % 4] + '"]').click()
              next += 450
            }
            await new Promise(requestAnimationFrame)
            if (draws !== last) frames++
            last = draws
          }
          const fps = (1000 * frames/(performance.now()-started)).toFixed(1)
          // Demand rendering should stop once the final turn finishes, even
          // after repeated reversals. Allow an occasional data refresh.
          let idle = 0
          const stop = performance.now() + 5000
          while (idle < 6 && performance.now() < stop) {
            await new Promise(requestAnimationFrame)
            idle = last === draws ? idle + 1 : 0
            last = draws
          }
          gl.drawElementsInstanced = draw
          return {renderer, frames, fps, min, full, resized, idle,
            restored: canvas.width === full[0] && canvas.height === full[1]}
        }""")
        print('1920x1080 viewport, 20 employees and a lead, camera movement', stats)
        assert stats['frames'] > 0 and stats['idle'] == 6
        assert stats['restored'] and not stats['resized']
        # Interrupt another turn by returning to the three-desk camera.
        page.evaluate("""() => document.querySelector(
            '[aria-label="Rotate left"]:enabled, [aria-label="Rotate right"]:enabled').click()""")
        page.evaluate("() => new Promise(requestAnimationFrame)")
    press('Show zone')
    expect(labels).to_have_count(0)
    page.wait_for_function('''([width, height]) => {
        const canvas = document.querySelector('.scene canvas')
        return canvas && canvas.width === width && canvas.height === height
    }''', arg=zone_size)
    press('2D desks')
    first = page.get_by_role('button', name=re.compile('Desk 1 .*Project lead'))
    first.press('Enter')
    expect(first).to_have_attribute('aria-pressed', 'true')
    active.press('Enter')
    expect(page.get_by_label('Personal board')).to_contain_text('Zara')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert not errors and not writes, (errors, writes)
    print(width, 'all desks, pointer, focus, zone, rotate and keyboard passed')
    page.close()


def check(browser, width):
    team = '--team' in sys.argv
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
    if team:
        names = 'Adil Bea Carla David Esha Farah Grace Hana Iris Julia Kai Lee Mei Noah Omar Pilar Quinn Ryan Sara Zara'.split()
        roles[:] = [dict(id='role' + str(i), title='Analyst', agent=agent, team='reports') for i in range(20)]
        view['assignments'] = [dict(id='staff' + str(i), roleId=role['id'], name=names[i], title=role['title'])
                               for i, role in enumerate(roles)]
        api['employees'] = [dict(id='staff0', name='Adil', title='Director', managerId=None, paused=False),
                            dict(id='staff19', name='Zara', title='Analyst', managerId='staff0', paused=False)]
        api['employees/staff19/impact'] = dict(employeeId='staff19', paused=False, assignments=[], preview='a'*64)
        plan['tasks'] = [dict(task, id='task' + str(i), role=role['id']) for i, role in enumerate(roles)]
        view['jobs'] = [dict(job, id='job' + str(i), taskId='task' + str(i),
                             status=('failed', 'running', 'queued', 'done')[i % 4]) for i in range(20)]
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

    page = browser.new_page(service_workers='block', viewport={'width': width, 'height': 1080 if team else 850},
                            reduced_motion='no-preference' if team and width == 1920 else 'reduce')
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
    if team:
        return overview(page, press, width, errors, writes, api)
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
    # A transferred job fails on a different computer. The desk and the
    # existing task link must agree on the destination and the last attempt.
    job.update(original)
    job.update(runnerId='studio', adapter='backup')
    api['board'][0].update(runnerId='studio')
    api['runners'].append(dict(api['runners'][0], id='studio', name='Studio PC',
                               lastSeen=datetime.now(timezone.utc).isoformat()))
    project.update(phase='blocked')
    del api['workspace']['control']
    sync()
    expect(desk).to_contain_text('Blocked')
    personal = page.get_by_label('Personal board')
    expect(personal).to_contain_text('backup · Studio PC')
    expect(personal).to_contain_text('Last attempt 2')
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
    expect(dialog).to_contain_text('Engineer · Studio PC · Attempt 2')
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
            args=[] if '--hardware' in sys.argv else ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'])
        try:
            for size in ((1920, 375) if '--team' in sys.argv else (375, 1366)):
                check(chromium, size)
        finally:
            chromium.close()
