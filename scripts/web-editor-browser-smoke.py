# Optional: python -m pip install playwright; FW_CHROMIUM_PATH=/path/to/chromium python scripts/web-editor-browser-smoke.py
import os, threading, functools, http.server
from playwright.sync_api import sync_playwright, expect
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(http.server.SimpleHTTPRequestHandler,directory=os.getcwd()))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}/'
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('FW_CHROMIUM_PATH') or None, args=['--no-sandbox'])
    for width,height,touch in [(1363,936,False),(393,852,True)]:
        page=browser.new_page(viewport={'width':width,'height':height},has_touch=touch,is_mobile=touch)
        page.route('**/api/ai/chatgpt/status', lambda route: route.fulfill(json={'connected':True,'connection':'fixture-connection','models':[{'slug':'fixture','display_name':'Fixture'}]}))
        sends=[]
        def send(route):
            sends.append(route.request.post_data_json)
            route.fulfill(json={'text':'<h1>KI-Vorschlag</h1>'})
        page.route('**/api/ai/chatgpt/send', send)
        page.goto(url,wait_until='domcontentloaded')
        page.locator('#createMenu').click()
        page.locator('#creationWheel button',has_text='Webseite').click()
        inp=page.get_by_role('textbox',name='HTML-Quelltext')
        html='<button id="quiz">1+1</button><output id="result"></output><script>document.getElementById("quiz").onclick=()=>{let x;try{parent.document.body;x="leak"}catch(e){x="blocked"}document.getElementById("result").textContent=x+"|2"}</script>'
        inp.fill(html)
        page.get_by_role('button',name='Speichern',exact=True).click()
        page.get_by_role('button',name='Vorschau starten').click()
        outer=page.frame_locator('.fw-web-preview > iframe')
        expect(page.locator('.fw-web-preview > iframe')).to_have_attribute('sandbox','allow-scripts')
        expect(outer.locator('iframe[title="HTML-Dokument"]')).to_have_count(1)
        frame=outer.frame_locator('iframe[title="HTML-Dokument"]')
        frame.locator('#quiz').click()
        expect(frame.locator('#result')).to_have_text('blocked|2')
        page.locator('details summary',has_text='Mit KI bearbeiten').click()
        prompt=page.get_by_role('textbox',name='KI-Änderungsauftrag')
        expect(prompt).to_be_visible(timeout=5000)
        prompt.fill('Erstelle neue Überschrift')
        page.get_by_role('button',name='Quelltext und Auftrag an ChatGPT senden').click()
        expect(page.get_by_role('textbox',name='KI-Änderungsvorschlag')).to_have_value('<h1>KI-Vorschlag</h1>')
        assert len(sends)==1 and html in sends[0]['messages'][1]['content']
        expect(inp).to_have_value(html)
        page.get_by_role('button',name='KI-Vorschlag übernehmen').click()
        expect(inp).to_have_value('<h1>KI-Vorschlag</h1>')
        page.get_by_role('button',name='Letzte Änderung rückgängig').click()
        expect(inp).to_have_value(html)
        page.once('dialog',lambda dialog: dialog.accept())
        page.locator('#officeFile').set_input_files({'name':'test.html','mimeType':'text/html','buffer':b'<h1>Importiert</h1>'})
        expect(inp).to_have_value('<h1>Importiert</h1>')
        page.get_by_role('button',name='Letzte Änderung rückgängig').click()
        expect(inp).to_have_value(html)
        page.get_by_role('button',name='Speichern',exact=True).click()
        page.locator('#officeBack').click()
        assert page.locator('.fw-web-preview iframe').count()==0
        page.wait_for_timeout(800)
        page.reload(wait_until='domcontentloaded')
        page.get_by_text('HTML-Webseite 1',exact=True).first.click()
        expect(page.get_by_role('textbox',name='HTML-Quelltext')).to_have_value(html,timeout=5000)
        assert page.locator('.fw-web-preview iframe').count()==0
        print(f'{width}x{height}: create/edit/sandbox preview, import, mock AI apply/undo, reload persistence passed.')
        page.close()
    browser.close()
server.shutdown()
