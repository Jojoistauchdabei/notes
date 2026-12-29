"""Timer navigation regression using the real Federwerk home/notebook/Code pages.

Optional: pip install playwright; playwright install chromium.
Run python scripts/ui-focus-timer-smoke.py from any directory. It uses dist/
after npm run build when available; otherwise the source HTML/JS (the Code
shell's return link works even without its separately built Monaco runtime).
"""
import functools
import http.server
import os
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright, expect


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


repo = Path(__file__).resolve().parents[1]
root = repo / 'dist' if (repo / 'dist' / 'index.html').exists() else repo
server = http.server.ThreadingHTTPServer(
    ('127.0.0.1', 0), functools.partial(Handler, directory=root))
threading.Thread(target=server.serve_forever, daemon=True).start()
url = f'http://127.0.0.1:{server.server_port}/'

with sync_playwright() as pw:
    options = {'args': ['--no-sandbox']}
    if os.environ.get('FEDERWERK_CHROMIUM'):
        options['executable_path'] = os.environ['FEDERWERK_CHROMIUM']
    browser = pw.chromium.launch(**options)
    for width, height, touch in [(1363, 936, False), (393, 852, True)]:
        context = browser.new_context(viewport={'width': width, 'height': height},
                                      has_touch=touch, is_mobile=touch)
        context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(url) else route.abort())
        page = context.new_page()
        page.set_default_timeout(5000)
        page.goto(url, wait_until='domcontentloaded')
        timer = page.locator('.dashboard-timer')
        clock = page.locator('#focusTime')
        expect(timer).to_be_hidden()

        def create(name):
            page.locator('#createMenu').click()
            wheel = page.get_by_role('dialog', name='Neu erstellen')
            wheel.get_by_role('button', name=name).click()

        create('Notizbuch')

        def open_timer():
            if width <= 800:
                page.locator('.ink-mobile-timer').click()
            expect(page.locator('.ink-clock')).to_be_visible()

        def go_home():
            page.get_by_role('button', name='Zur Bibliothek').first.click()

        def open_notebook():
            page.locator('#dashRecent').get_by_role('button', name='Neues Buch 1').click()
            open_timer()

        def visit_code_and_back(expire=False):
            create('Code')
            expect(page).to_have_url(url + 'code/index.html')
            if expire:
                page.wait_for_timeout(3300)
            page.get_by_role('link', name='← Federwerk').click()
            expect(page).to_have_url(url + 'index.html')

        def elapsed():
            total = 0
            for part in clock.inner_text().split(':'):
                total = total * 60 + int(part)
            return total

        def configure(mode, minutes=0, seconds=0):
            page.locator('.ink-clock .focus-time-edit').click()
            dialog = page.locator('.focus-timer-dialog')
            dialog.locator('[name=mode]').select_option(mode)
            if mode == 'countdown':
                dialog.locator('[name=minutes]').fill(str(minutes))
                dialog.locator('[name=seconds]').fill(str(seconds))
            dialog.get_by_role('button', name='Übernehmen').click()

        open_timer()
        configure('countdown', 3)
        page.locator('.ink-clock').get_by_role('button', name='Timer starten').click()
        go_home()
        expect(timer).to_be_visible()
        before = elapsed()
        visit_code_and_back()
        expect(timer).to_be_visible()
        page.reload(wait_until='domcontentloaded')
        expect(timer).to_be_visible()
        page.wait_for_function("before => Number(focusTime.textContent.split(':')[0])*60 + Number(focusTime.textContent.split(':')[1]) < before", arg=before)
        assert 150 < elapsed() < before <= 180
        expect(page.locator('#focusToggle')).to_have_attribute('aria-label', 'Timer pausieren')
        page.locator('#focusToggle').click()
        expect(timer).to_be_hidden()
        paused = elapsed()
        visit_code_and_back()
        expect(timer).to_be_hidden()
        page.reload(wait_until='domcontentloaded')
        expect(timer).to_be_hidden()
        assert elapsed() == paused, (paused, elapsed())
        open_notebook()
        expect(page.locator('.ink-clock strong')).to_have_text(clock.inner_text())
        page.locator('.ink-clock .focus-time-edit').click()
        dialog = page.locator('.focus-timer-dialog')
        expect(dialog.locator('[name=minutes]')).to_have_value('3')
        expect(dialog.locator('[name=seconds]')).to_have_value('0')
        dialog.get_by_role('button', name='Abbrechen').click()

        configure('stopwatch')
        page.locator('.ink-clock').get_by_role('button', name='Timer starten').click()
        go_home()
        expect(timer).to_be_visible()
        page.wait_for_function("document.getElementById('focusTime').textContent !== '00:00'")
        running_before = elapsed()
        visit_code_and_back()
        expect(timer).to_be_visible()
        page.reload(wait_until='domcontentloaded')
        expect(timer).to_be_visible()
        expect(clock).not_to_have_text(f'00:{running_before:02d}')
        assert running_before < elapsed() < 60
        page.locator('#focusToggle').click()
        paused = elapsed()
        expect(timer).to_be_hidden()
        visit_code_and_back()
        expect(timer).to_be_hidden()
        page.reload(wait_until='domcontentloaded')
        expect(timer).to_be_hidden()
        assert elapsed() == paused
        open_notebook()
        expect(page.locator('.ink-clock strong')).to_have_text(clock.inner_text())
        page.locator('.ink-clock .focus-time-edit').click()
        expect(dialog.locator('[name=mode]')).to_have_value('stopwatch')
        dialog.get_by_role('button', name='Abbrechen').click()

        # New tab without opener does not share the session timer.
        other = context.new_page()
        other.goto(url, wait_until='domcontentloaded')
        expect(other.locator('.dashboard-timer')).to_be_hidden()
        expect(other.locator('#focusTime')).to_have_text('25:00')
        other.close()

        configure('countdown', seconds=3)
        page.locator('.ink-clock').get_by_role('button', name='Timer starten').click()
        go_home()
        expect(timer).to_be_visible()
        visit_code_and_back(expire=True)
        for _ in range(2):
            expect(timer).to_be_hidden()
            expect(clock).to_have_text('00:00')
            expect(page.locator('#focusToggle')).to_have_attribute('aria-label', 'Timer starten')
            page.reload(wait_until='domcontentloaded')
        open_notebook()
        expect(page.locator('.ink-clock strong')).to_have_text('00:00')
        context.close()
        print(f'PASS {width}x{height}: Code navigation and reload preserve running/paused countdown and stopwatch; tab isolation; expiry in Code', flush=True)
    browser.close()
server.shutdown()
