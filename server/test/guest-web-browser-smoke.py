# Optional test: CHROMIUM_PATH=/path/to/chromium python server/test/guest-web-browser-smoke.py
# Run npm ci and npm run build first. All data and accounts disposable, loopback only.
import os, tempfile, subprocess, socket, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
repo=str(Path(__file__).resolve().parents[2])
with tempfile.TemporaryDirectory() as d:
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port=sock.getsockname()[1]
    url=f'http://127.0.0.1:{port}/'
    env=dict(os.environ,FW_PORT=str(port),FW_HOST='127.0.0.1',FW_APP_DIR=repo,FW_DATA_DIR=d,FW_FILES_DIR=d+'/files',FW_ARCHIVE_DIR=d+'/archive',FW_SESSION_SECRET='test-only')
    server=subprocess.Popen(['node','server/index.js'],cwd=repo,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        for i in range(100):
            try:
                urllib.request.urlopen(url+'api/health',timeout=.5); break
            except Exception: time.sleep(.1)
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'), args=['--no-sandbox'])
            owner_ctx=browser.new_context()
            owner=owner_ctx.new_page()
            owner.goto(url,wait_until='domcontentloaded')
            owner.wait_for_function('window.FederwerkApi && window.state')
            owner.evaluate("async ()=>{await FederwerkApi.register('owner@example.org','test-password-123','Owner');}")
            owner.locator('#createMenu').click()
            owner.locator('#creationWheel button',has_text='Webseite').click()
            inp=owner.get_by_role('textbox',name='HTML-Quelltext')
            html='<button id="quiz">1+1</button><output id="result"></output><script>document.getElementById("quiz").onclick=()=>{let x;try{parent.document.body;x="leak"}catch(e){x="blocked"}document.getElementById("result").textContent=x+"|2"}</script>'
            inp.fill(html)
            owner.get_by_text('Als Webseite teilen (Gastlink)',exact=True).click()
            owner.get_by_role('button',name='Leselink erzeugen').click()
            inp_link=owner.get_by_role('textbox',name='Webseiten-Gastlink')
            expect(inp_link).to_be_visible(timeout=10000)
            link=inp_link.input_value()
            assert '#guest=' in link
            inp.fill('<h1>Spätere private Änderung</h1>')
            reader=browser.new_context(viewport={'width':393,'height':852},has_touch=True,is_mobile=True)
            guest=reader.new_page()
            guest.goto(link,wait_until='domcontentloaded')
            guest.get_by_role('button',name='Gastlink öffnen').click()
            expect(guest.get_by_role('button',name='Isolierte Vorschau starten')).to_be_visible(timeout=10000)
            assert not reader.cookies() and '#guest=' not in guest.url
            assert guest.locator('iframe').count()==0
            guest.get_by_role('button',name='Isolierte Vorschau starten').click()
            outer=guest.frame_locator('#guestWebPreview > iframe')
            expect(guest.locator('#guestWebPreview > iframe')).to_have_attribute('sandbox','allow-scripts')
            expect(outer.locator('iframe[title="HTML-Dokument"]')).to_have_count(1)
            frame=outer.frame_locator('iframe[title="HTML-Dokument"]')
            frame.locator('#quiz').click()
            expect(frame.locator('#result')).to_have_text('blocked|2')
            assert guest.evaluate("async()=> (await fetch('/api/docs')).status") == 401
            assert not guest.get_by_text('Spätere private Änderung').count()
            print('PASS: isolated mobile guest opens frozen HTML snapshot, local script works, parent DOM/account denied',flush=True)
            owner.get_by_role('button',name='Gastlink widerrufen').click(timeout=10000)
            expect(guest.locator('#guestWebStatus')).to_contain_text('Gastfreigabe beendet',timeout=15000)
            assert guest.locator('iframe').count()==0
            print('PASS: revoke removes running guest preview; no source or account access',flush=True)
            browser.close()
    finally:
        server.terminate()
        try:server.wait(timeout=5)
        except subprocess.TimeoutExpired:server.kill()
