# Optional real Chromium regression smoke: pip install playwright; playwright install chromium.
# From any directory: python scripts/ui-smoke.py
# Override Chromium binary with FEDERWERK_CHROMIUM when needed.
import os, threading, functools, http.server
from pathlib import Path
from playwright.sync_api import sync_playwright
class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*args): pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=Path(__file__).resolve().parents[1]))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}/'
with sync_playwright() as pw:
    options = {'args':['--no-sandbox']}
    if os.environ.get('FEDERWERK_CHROMIUM'): options['executable_path']=os.environ['FEDERWERK_CHROMIUM']
    browser=pw.chromium.launch(**options)
    for width,height,touch in [(1363,936,False),(820,1180,True),(393,852,True),(320,640,True)]:
        page=browser.new_page(viewport={'width':width,'height':height},has_touch=touch,is_mobile=touch)
        errors=[];page.on('pageerror',lambda e: errors.append(str(e)))
        page.goto(url,wait_until='domcontentloaded')
        page.locator('#focusTime').wait_for(state='attached')
        assert not page.locator('.dashboard-timer').is_visible()
        assert page.locator('.dash-ai').is_visible() and page.locator('.dashboard-tools').count()==0
        page.locator('.dash-ai').click()
        assert page.locator('.fw-home-chat.is-open').is_visible()
        page.keyboard.press('Escape')
        page.locator('#createMenu summary').click()
        page.get_by_role('button',name='Notizbuch',exact=True).click()
        assert page.locator('#viewBook.active').is_visible()
        overflow=page.evaluate("""() => [...document.querySelectorAll('.app-header > *, .ink-nav > *')].filter(e => e.getBoundingClientRect().width>0).map(e=>[e.className,e.getBoundingClientRect().left,e.getBoundingClientRect().right]).filter(a=>a[1]<-1||a[2]>innerWidth+1)""")
        assert not overflow,(width,'overflow',overflow)
        if width<=800: page.locator('.ink-mobile-timer').click()
        assert page.locator('.ink-clock').is_visible()
        page.locator('.ink-clock .focus-time-edit').click()
        dialog=page.locator('.focus-timer-dialog')
        assert dialog.is_visible()
        dialog.locator('[name=minutes]').fill('1')
        dialog.locator('[name=seconds]').fill('5')
        dialog.get_by_role('button',name='Übernehmen').click()
        assert page.locator('#focusTime').inner_text()=='01:05'
        assert page.locator('.ink-clock strong').inner_text()=='01:05'
        page.locator('.ink-clock').get_by_role('button',name='Timer starten').click()
        assert page.locator('.ink-clock').get_by_role('button',name='Timer pausieren').is_visible()
        page.get_by_role('button',name='Zur Bibliothek').first.click()
        assert page.locator('.dashboard-timer').is_visible()
        grip=page.locator('.dashboard-timer-grip'); old=page.locator('.dashboard-timer').bounding_box(); grip.press('ArrowLeft')
        assert page.locator('.dashboard-timer').bounding_box()['x']<old['x']
        grip.press('Enter')
        page.locator('#focusToggle').click()
        assert not page.locator('.dashboard-timer').is_visible()
        page.get_by_role('button',name='Neues Buch 1',exact=False).first.click()
        if width<=800: page.locator('.ink-mobile-timer').click()
        page.locator('.ink-clock .focus-time-edit').click()
        dialog.locator('[name=mode]').select_option('stopwatch')
        assert not dialog.locator('[name=minutes]').is_visible()
        dialog.get_by_role('button',name='Übernehmen').click()
        assert page.locator('#focusTime').inner_text()=='00:00'
        if width<=800: page.locator('.ink-mobile-timer').click()
        # Page chooser, blank page, multi-file chooser control.
        page.locator('.ink-page-add').click()
        assert page.locator('#inkPageOptions').is_visible()
        page.get_by_role('button',name='Leere Seite hinzufügen').click()
        assert page.locator('.ink-pages span').inner_text()=='2 / 2'
        page.locator('.ink-page-add').click()
        assert page.locator('#inkPageOptions').is_visible()
        assert page.locator('#inkPageFiles').get_attribute('multiple') is not None
        page.keyboard.press('Escape')
        # Pen action opens only contextual settings, exact stroke width.
        pen=page.locator('[data-tool=pen]')
        pen.click()
        assert page.locator('#inkPenOptions').is_visible()
        assert not page.locator('#inkToolOptions').is_visible()
        precise=page.get_by_role('spinbutton',name='Exakte Stiftstärke')
        precise.fill('7')
        assert page.locator('#penSize').input_value()=='7'
        page.keyboard.press('Escape')
        assert page.evaluate('document.activeElement?.dataset.tool==="pen"')
        more=page.get_by_role('button',name='Weitere Werkzeuge und Import')
        more.click()
        assert page.locator('#inkToolOptions').is_visible()
        page.get_by_role('button',name='Papier, Seiten und geteilte Ansicht').click()
        assert not page.locator('#inkToolOptions').is_visible()
        assert more.get_attribute('aria-expanded')=='false'
        assert page.locator('#inkDocumentOptions').is_visible()
        page.keyboard.press('Escape')
        # Side palette keyboard and drag on desktop.
        if width>800:
            grip=page.locator('.ink-palette-grip')
            assert grip.is_visible()
            old=page.locator('.ink-palette').bounding_box()
            grip.press('ArrowLeft')
            moved=page.locator('.ink-palette').bounding_box()
            assert moved['x']<old['x'],(old,moved)
            grip.press('Enter')
            assert page.locator('.ink-palette').evaluate('(e)=>e.style.position')==''
            box=grip.bounding_box()
            page.mouse.move(box['x']+box['width']/2,box['y']+box['height']/2)
            page.mouse.down()
            page.mouse.move(box['x']+box['width']/2-35,box['y']+box['height']/2-20,steps=6)
            page.mouse.up()
            assert page.locator('.ink-palette').bounding_box()['x']<old['x']
            grip.press('Enter')
        # Share still includes mail and original Beamer, AI button available.
        ai=page.locator('.app-header').get_by_role('button',name='KI-Chat öffnen')
        assert ai.is_visible()
        ai.click()
        assert page.locator('.fw-home-chat.is-open').is_visible()
        page.keyboard.press('Escape')
        page.locator('.ink-share summary').click()
        assert page.locator('.ink-share #presentBtn').is_visible()
        assert page.locator('.ink-share button[aria-label="Seite per E-Mail teilen"]').is_visible()
        page.keyboard.press('Escape')
        assert not errors,errors
        print(f'PASS {width}x{height}: timer, responsive editor, page chooser, pen settings, focus, share',flush=True)
        page.close()
    browser.close()
